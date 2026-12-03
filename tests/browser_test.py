from pathlib import Path
from playwright.sync_api import sync_playwright
import json,threading,http.server,functools,datetime
BASE=Path(__file__).resolve().parents[2]
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*a):pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(BASE)));threading.Thread(target=srv.serve_forever,daemon=True).start();url='https://preview.test/Preview.html'
fixture=[dict(id='TEST1',name='테스트 공영주차장',address='서울특별시 중구 테스트로 1',region='서울',lat=37.5,lon=127,feeType='유료',baseMinutes=30,baseFee=500,extraMinutes=10,extraFee=300,kind='공영',capacity=20,accessible='Y',weekday=['09:00','22:00'],saturday=['09:00','22:00'],holiday=['09:00','22:00']),dict(id='TEST2',name='테스트 무료주차장',address='서울특별시 중구 테스트로 2',region='서울',lat=37.501,lon=127,feeType='무료',kind='공영',capacity=30)]
manifest=dict(schema=1,status='ready',count=2,generatedAt='2026-12-02T00:00:00Z',shards=[dict(region='서울',file='part-0123456789abcdef.json',count=2,bounds=[37.5,127,37.501,127])]);live={'status':'ok','live':{'TEST1':{'capacity':20,'available':8,'observedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'provider':'TEST FIXTURE'}}}
with sync_playwright() as p:
 b=p.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox']);c=b.new_context(geolocation={'latitude':37.5,'longitude':127},permissions=['geolocation']);page=c.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def local_route(route):
  from urllib.parse import urlparse
  path=BASE/urlparse(route.request.url).path.lstrip('/')
  if not path.is_file():return route.fulfill(status=404,body='Not found')
  ct={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json'}.get(path.suffix,'application/octet-stream')
  route.fulfill(status=200,content_type=ct,body=path.read_bytes())
 page.route('https://preview.test/**',local_route);page.route('**/blogger.googleusercontent.com/**',lambda r:r.abort());page.route('**/data/manifest.json',lambda r:r.fulfill(json=manifest));page.route('**/data/part-0123456789abcdef.json',lambda r:r.fulfill(json=fixture));page.route('**/api/live/seoul',lambda r:r.fulfill(json=live));page.route('**/api/places?*',lambda r:r.fulfill(json={'status':'ok','places':[{'name':'테스트 목적지','address':'테스트 주소','lat':37.5,'lon':127}]}))
 page.goto(url);page.wait_for_selector('#bv-parking-play.bp-ready');page.click('#bp-go');page.wait_for_function("document.getElementById('bp-count').textContent.includes('2곳')");assert page.locator('.bp-card').count()==2;assert '8대' in page.locator('#bp-results').inner_text();page.check('#bp-free');assert page.locator('.bp-card').count()==1;page.uncheck('#bp-free');page.get_by_role('button',name='비교 +').first.click();assert '3,200원' in page.locator('#bp-compare').inner_text();page.locator('#bp-minutes').fill('180');page.locator('#bp-minutes').dispatch_event('change');assert '5,000원' in page.locator('#bp-compare').inner_text();page.get_by_role('button',name='☆').first.click();page.check('#bp-onlyfav');assert page.locator('.bp-card').count()==1;page.uncheck('#bp-onlyfav');page.click('#bp-save-car');page.wait_for_selector('#bp-car-info a');page.click('#bp-delete-car');assert page.locator('#bp-car-info a').count()==0
 for w in [320,390,768,1280]:
  page.set_viewport_size({'width':w,'height':900});assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),w
 page.click('button[data-mode="destination"]');page.fill('#bp-q','테스트');page.click('#bp-go');page.get_by_role('button',name='테스트 목적지 · 테스트 주소').click();page.wait_for_function("document.getElementById('bp-count').textContent.includes('2곳')");assert not errors,errors
 page.unroute('**/data/manifest.json');page.reload();page.wait_for_selector('#bv-parking-play.bp-ready');page.click('#bp-go');page.wait_for_function("document.getElementById('bp-status').textContent.includes('CSV')");assert page.locator('.bp-card').count()==0
 b.close();print('PASS: Chromium mocked GPS, 2 records, live status, free filter, price compare, favorites, car save/delete, destination selection, 320/390/768/1280 no overflow, empty-manifest fallback; no page errors.')
srv.shutdown()
