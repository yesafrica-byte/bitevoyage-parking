"""Generate V135 app from the user's existing V134 app. Fail on mismatched anchors."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
public=root/'public'
s=(public/'app-v134.mjs').read_text(encoding='utf-8')
def change(a,b):
 global s
 count=s.count(a)
 if count!=1: raise SystemExit(f'Expected exactly one V134 anchor, found {count}: {a[:100]}')
 s=s.replace(a,b,1)
change("import {search,candidates,maps as originalMaps,openState,validNum} from './core-v134.mjs';", "import {search,candidates,maps as originalMaps,openState,validNum,coordinates,priceLabel,operationLabel} from './core-v135.mjs';")
change("const filterIds=['free','public','access','open','live','available','onlyfav'];", "const filterIds=['free','public','access','open','live','available','onlyfav','restricted'];")
change("function setupPanels(){", """function setupPanels(){
  if(!$('restricted')){const label=el('label',undefined,'bp-quality-option');const input=el('input');input.type='checkbox';input.id='bp-restricted';label.append(input,document.createTextNode('특수차량·이용 제한 시설도 표시'));const host=$('free').closest('.bp-filters')||$('free').parentElement.parentElement;host.append(label);}
  $('restricted').addEventListener('change',()=>apply());
  const note=el('p','무료 필터는 공식 기본정보상 무료이며 상충·제한 조건이 발견되지 않은 시설만 표시합니다. 운영시간은 한국시간 기준 시간표이며 공휴일·현장 상황은 별도 확인하세요.','bp-quality-note');$('restricted').parentElement.after(note);
""")
change("['free','무료']", "['free','무료 (기본정보)']")
change("free:$('free').checked,publicOnly:", "free:$('free').checked,includeRestricted:$('restricted').checked,publicOnly:")
change("favorites:null});", "favorites:null,includeRestricted:true});")
change("btn('모든 필터 해제',resetFilters,'bp-btn')", "btn('모든 필터 해제',resetFilters,'bp-btn'),btn('이용 제한 시설 포함 검색',()=>{resetFilters();$('restricted').checked=true;apply();},'bp-btn')")
change("const money=n=>n===null?'확인 필요':n===0?'무료':Number(n).toLocaleString('ko-KR')+'원';", "const money=n=>n===null||n===undefined||n===''?'미확인':Number(n).toLocaleString('ko-KR')+'원';")
change("money(p.cost),p.feeType||'요금 미확인'", "priceLabel(p),p.feeLabel||'요금 미확인'")
change("c.append(grid);const livePanel", """c.append(grid);const quality=el('div',undefined,'bp-quality-line');quality.append(el('span',p.feeLabel,'bp-quality-tag '+(p.feeQuality==='free'?'bp-quality-free':p.feeQuality==='paid'?'':'bp-quality-warn')),el('span',operationLabel(p),'bp-quality-tag'));if(p.accessLabel)quality.append(el('span',p.accessLabel,'bp-quality-tag bp-quality-warn'));if(!coordinates(p))quality.append(el('span','좌표 미확인 · 주소 검색 권장','bp-quality-tag bp-quality-warn'));c.append(quality);const livePanel""")
change("const x=search([p],{minutes:+$('minutes').value,live:S.live})[0];a.append(el('span',p.name),el('strong',money(x.cost))", "const x=search([p],{minutes:+$('minutes').value,live:S.live,includeRestricted:true})[0];a.append(el('span',p.name),el('strong',x?priceLabel(x):'확인 필요')")
change("if(!validNum(p.lat)||!validNum(p.lon))continue;", "if(!coordinates(p))continue;")
# Keep map action usable for other cards, but prevent invalid coordinate selection.
change("selectedId=p.id;if(await showMap())land($('map'));", "if(!coordinates(p)){msg('좌표 미확인 · 외부 지도에서 주소로 검색하세요.');return;}selectedId=p.id;if(await showMap())land($('map'));")
change("if(validNum(p.lat)&&validNum(p.lon)&&Math.abs(Number(p.lat))<=90&&Math.abs(Number(p.lon))<=180)","if(coordinates(p))")
change("// V1.3.4: filter/sort UX, no-result recovery and responsive layout; verified live paths unchanged.", "// V1.3.5: conservative basic-data quality; existing live paths unchanged.")
if '--check' in sys.argv:
 if (public/'app-v135.mjs').read_text(encoding='utf-8')!=s:raise SystemExit('Generated app differs')
else:
 (public/'app-v135.mjs').write_text(s,encoding='utf-8')
 print('Generated public/app-v135.mjs from existing V134')
