"""Build schema-1 regional shards from the official national parking CSV.
Preserve source identifiers separately; deterministic composite IDs avoid collisions.
"""
import csv, json, sys, pathlib, hashlib, datetime, math, collections, unicodedata
R=pathlib.Path(__file__).resolve().parents[1]
OUT=R/'public/data'
REGIONS=['서울','부산','대구','인천','광주','대전','울산','세종','경기','강원','충북','충남','전북','전남','경북','경남','제주']
FULL=['서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시','경기도','강원특별자치도','충청북도','충청남도','전북특별자치도','전라남도','경상북도','경상남도','제주특별자치도']
ALIASES=dict(zip(FULL,REGIONS)); ALIASES.update({'강원도':'강원','전라북도':'전북','제주도':'제주','전븍특별자치도':'전북','경상남동':'경남'}); ALIASES.update(zip(REGIONS,REGIONS))
GWANGJU={'동구','서구','남구','북구','광산구'}
JEONNAM=set('목포시 여수시 순천시 나주시 광양시 담양군 곡성군 구례군 고흥군 보성군 화순군 장흥군 강진군 해남군 영암군 무안군 함평군 영광군 장성군 완도군 진도군 신안군'.split())
def num(s):
 try:
  n=float(str(s).replace(',','').strip()); return n if math.isfinite(n) and n>=0 else None
 except (ValueError,TypeError):return None
def read(path):
 for enc in ['utf-8-sig','cp949']:
  try:
   with open(path,encoding=enc,newline='') as f:return list(csv.DictReader(f)),enc
  except UnicodeDecodeError:pass
 raise ValueError('CSV encoding not supported')
def normalize(s):return ''.join(unicodedata.normalize('NFKC',s).split())
def region_for(*values):
 for value in values:
  parts=value.split()
  if not parts:continue
  if parts[0]=='전남광주통합특별시':
   if len(parts)>1 and parts[1] in GWANGJU:return '광주'
   if len(parts)>1 and parts[1] in JEONNAM:return '전남'
   continue
  if parts[0] in ALIASES:return ALIASES[parts[0]]
  for full,short in zip(FULL,REGIONS):
   if value.startswith(full):return short
 return '기타'
def identity(r):
 return tuple(normalize(r.get(k,'')) for k in ('주차장관리번호','제공기관코드','관리기관명','주차장명'))+(normalize(r.get('소재지도로명주소') or r.get('소재지지번주소','')),)
def make_id(key):
 return key[0]+':'+hashlib.sha256(json.dumps(key,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()[:20]
def build(path):
 rows,encoding=read(path); groups={}; identities=collections.defaultdict(list); invalid=0
 if not rows or not {'주차장관리번호','주차장명','요금정보'}.issubset({k.strip() for k in rows[0]}):raise ValueError('Expected official CSV Korean column names')
 for row in rows:
  r={k.strip():str(v or '').strip() for k,v in row.items() if k is not None}
  if not r.get('주차장관리번호') or not r.get('주차장명'):invalid+=1;continue
  identities[identity(r)].append(r)
 if not identities:raise ValueError('No valid rows; preserve prior data')
 conflicts=[]; missing_coords=0; fee_uncertain=0; seen_ids=set(); fee_counts=collections.Counter(); merged=0
 for key,rs in sorted(identities.items()):
  # Select newest record. For equally recent conflicting records, leave conflicting nonempty values unknown.
  latest=max(r.get('데이터기준일자','') for r in rs); newest=[r for r in rs if r.get('데이터기준일자','')==latest]
  r=max(newest,key=lambda x:(sum(bool(v) for v in x.values()),json.dumps(x,ensure_ascii=False,sort_keys=True))).copy()
  disputed=[]
  if len(rs)>1:
   merged+=len(rs)-1
   for k in r:
    vals={x.get(k,'') for x in newest if x.get(k,'')}
    if len(vals)>1 and k not in ('특기사항',):r[k]='';disputed.append(k)
   notes=sorted({x.get('특기사항','') for x in newest if x.get('특기사항','')})
   if len(notes)>1:r['특기사항']=' / '.join(notes)+' (원본 기재 차이: 운영기관 확인 필요)'
   if disputed:r['특기사항']=(r.get('특기사항','')+' / 원본 상충 항목: '+', '.join(disputed)+' (확인 필요)').strip(' /')
   conflicts.append({'sourceId':key[0],'name':r.get('주차장명'),'records':len(rs),'latest':latest,'disputed':disputed})
  g=lambda k:r.get(k,''); id=make_id(key)
  if id in seen_ids:raise ValueError('ID collision')
  seen_ids.add(id)
  addr=g('소재지도로명주소') or g('소재지지번주소'); region=region_for(addr,g('소재지지번주소'),g('제공기관명'),g('관리기관명'))
  lat,lon=num(g('위도')),num(g('경도'))
  if lat is None or lon is None or not (32<lat<40 and 123<lon<133):lat=lon=None;missing_coords+=1
  raw_fee=g('요금정보'); fee_type='혼합' if raw_fee in ('유료+무료','무료+유료') else raw_fee
  base_fee=num(g('주차기본요금')); extra_fee=num(g('추가단위요금'))
  # A zero-only paid tariff cannot establish a zero cost; retain raw source values for audit.
  uncertain=fee_type=='유료' and base_fee==0 and (extra_fee is None or extra_fee==0)
  if uncertain:fee_uncertain+=1;base_fee=None;extra_fee=None
  p=dict(id=id,sourceId=key[0],name=g('주차장명'),address=addr,region=region,lat=lat,lon=lon,kind=g('주차장구분'),type=g('주차장유형'),capacity=num(g('주차구획수')),feeType=fee_type,baseMinutes=num(g('주차기본시간')),baseFee=base_fee,extraMinutes=num(g('추가단위시간')),extraFee=extra_fee,dayPassMinutes=num(g('1일주차권요금적용시간')),dayPassFee=num(g('1일주차권요금')),days=g('운영요일'),weekday=[g('평일운영시작시각'),g('평일운영종료시각')],saturday=[g('토요일운영시작시각'),g('토요일운영종료시각')],holiday=[g('공휴일운영시작시각'),g('공휴일운영종료시각')],accessible=g('장애인전용주차구역보유여부'),notes=g('특기사항'),agency=g('관리기관명'),phone=g('전화번호'),date=g('데이터기준일자'),payment=g('결제방법'),source='전국주차장정보표준데이터',providerCode=g('제공기관코드'),providerName=g('제공기관명'),rawFeeType=raw_fee,rawBaseFee=g('주차기본요금'),rawExtraFee=g('추가단위요금'),feeUncertain=uncertain)
  fee_counts[fee_type]+=1;groups.setdefault(region,[]).append(p)
 OUT.mkdir(parents=True,exist_ok=True)
 manifest={'schema':1,'status':'ready','generatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'count':len(seen_ids),'source':'https://www.data.go.kr/data/15012896/standard.do','shards':[],'rejected':invalid}
 for region,ps in sorted(groups.items()):
  ps.sort(key=lambda p:p['id']); raw=json.dumps(ps,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode(); sha=hashlib.sha256(raw).hexdigest()[:16]; file=f'part-{sha}.json';(OUT/file).write_bytes(raw)
  coords=[p for p in ps if p['lat'] is not None]; bounds=[min(p['lat'] for p in coords),min(p['lon'] for p in coords),max(p['lat'] for p in coords),max(p['lon'] for p in coords)] if coords else None
  manifest['shards'].append({'region':region,'file':file,'count':len(ps),'bounds':bounds})
 tmp=OUT/'manifest.tmp';tmp.write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8');tmp.replace(OUT/'manifest.json')
 audit={'inputRows':len(rows),'encoding':encoding,'outputRows':len(seen_ids),'rejected':invalid,'mergedSameIdentity':merged,'missingOrInvalidCoords':missing_coords,'uncertainPaidTariffs':fee_uncertain,'feeCounts':dict(fee_counts),'regions':{s['region']:s['count'] for s in manifest['shards']},'conflicts':conflicts,'sourceSha256':hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()}
 (R/'docs').mkdir(exist_ok=True);(R/'docs/data-build-audit.json').write_text(json.dumps(audit,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(audit,ensure_ascii=False,indent=2))
if __name__=='__main__':build(sys.argv[1])
