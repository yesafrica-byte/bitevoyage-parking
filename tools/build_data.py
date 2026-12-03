"""Build immutable regional shards from the official national parking CSV."""
import csv,json,sys,pathlib,hashlib,datetime,math
R=pathlib.Path(__file__).resolve().parents[1]; OUT=R/'public/data'; OUT.mkdir(exist_ok=True)
REGIONS=['서울','부산','대구','인천','광주','대전','울산','세종','경기','강원','충북','충남','전북','전남','경북','경남','제주']
FULL=['서울특별시','부산광역시','대구광역시','인천광역시','광주광역시','대전광역시','울산광역시','세종특별자치시','경기도','강원특별자치도','충청북도','충청남도','전북특별자치도','전라남도','경상북도','경상남도','제주특별자치도']
ALIASES=dict(zip(FULL,REGIONS)); ALIASES.update({'강원도':'강원','전라북도':'전북','제주도':'제주'}); ALIASES.update(zip(REGIONS,REGIONS))
def num(s):
 try:
  n=float(str(s).replace(',','').strip()); return n if math.isfinite(n) and n>=0 else None
 except (ValueError,TypeError): return None
def read(path):
 for enc in ['utf-8-sig','cp949']:
  try:
   with open(path,encoding=enc,newline='') as f:return list(csv.DictReader(f))
  except UnicodeDecodeError:pass
 raise ValueError('CSV encoding not supported')
def build(path):
 rows=read(path); groups={}; seen={}; invalid=0
 if not rows or not {'주차장관리번호','주차장명','요금정보'}.issubset({k.strip() for k in rows[0]}):raise ValueError('Expected official CSV Korean column names')
 for row in rows:
  r={k.strip():str(v or '').strip() for k,v in row.items() if k is not None}; g=lambda k:r.get(k,'')
  id=g('주차장관리번호'); name=g('주차장명'); addr=g('소재지도로명주소') or g('소재지지번주소'); region=ALIASES.get(addr.split()[0] if addr else '', '기타')
  if not id or not name:invalid+=1;continue
  lat,lon=num(g('위도')),num(g('경도'))
  if lat is None or lon is None or not (32<lat<40 and 123<lon<133):lat=lon=None
  p=dict(id=id,name=name,address=addr,region=region,lat=lat,lon=lon,kind=g('주차장구분'),type=g('주차장유형'),capacity=num(g('주차구획수')),feeType=g('요금정보'),baseMinutes=num(g('주차기본시간')),baseFee=num(g('주차기본요금')),extraMinutes=num(g('추가단위시간')),extraFee=num(g('추가단위요금')),dayPassMinutes=num(g('1일주차권요금적용시간')),dayPassFee=num(g('1일주차권요금')),days=g('운영요일'),weekday=[g('평일운영시작시각'),g('평일운영종료시각')],saturday=[g('토요일운영시작시각'),g('토요일운영종료시각')],holiday=[g('공휴일운영시작시각'),g('공휴일운영종료시각')],accessible=g('장애인전용주차구역보유여부'),notes=g('특기사항'),agency=g('관리기관명'),phone=g('전화번호'),date=g('데이터기준일자'),payment=g('결제방법'),source='전국주차장정보표준데이터')
  if id not in seen or p['date']>seen[id]['date']:seen[id]=p
 for p in seen.values():groups.setdefault(p['region'],[]).append(p)
 if not seen:raise ValueError('No valid rows; preserve prior data')
 manifest={'schema':1,'status':'ready','generatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'count':len(seen),'source':'https://www.data.go.kr/data/15012896/standard.do','shards':[],'rejected':invalid}
 for region,ps in sorted(groups.items()):
  ps.sort(key=lambda p:p['id']); raw=json.dumps(ps,ensure_ascii=False,separators=(',',':')).encode(); sha=hashlib.sha256(raw).hexdigest()[:16]; file=f'part-{sha}.json';(OUT/file).write_bytes(raw)
  coords=[p for p in ps if p['lat'] is not None]; bounds=[min(p['lat'] for p in coords),min(p['lon'] for p in coords),max(p['lat'] for p in coords),max(p['lon'] for p in coords)] if coords else None
  manifest['shards'].append({'region':region,'file':file,'count':len(ps),'bounds':bounds})
 tmp=OUT/'manifest.tmp';tmp.write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8');tmp.replace(OUT/'manifest.json');print(json.dumps(manifest,ensure_ascii=False))
if __name__=='__main__':build(sys.argv[1])
