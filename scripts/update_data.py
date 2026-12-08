#!/usr/bin/env python3
"""从新浪财经拉沪锌主力连续(ZN0)日线，合并进 data/zn0.js。
GitHub Actions 每个交易日收盘后运行；连不上新浪时退出码 0 并保留旧数据。"""
import json, re, sys, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

URL = 'https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20x=/InnerFuturesNewService.getDailyKLine?symbol=ZN0'
P = Path(__file__).resolve().parent.parent / 'data' / 'zn0.js'
KEYS = 'd o h l c v p s'.split()

def num(x):
    x = str(x)
    return x[:-4] if x.endswith('.000') else x

def fetch():
    req = urllib.request.Request(URL, headers={'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.sina.com.cn/'})
    txt = urllib.request.urlopen(req, timeout=30).read().decode('utf-8', 'replace')
    m = re.search(r'\((\[.*\])\)', txt, re.S)
    if not m:
        raise ValueError('返回格式不对: ' + txt[:200])
    raw = json.loads(m.group(1))
    rows = []
    for r in raw:
        row = {k: (r[k] if k == 'd' else num(r[k])) for k in KEYS}
        if re.fullmatch(r'\d{4}-\d\d-\d\d', row['d']) and float(row['c']) > 0:
            rows.append(row)
    return rows

def main():
    txt = P.read_text('utf-8')
    head = 'window.ZN_SNAPSHOT='
    snap = json.loads(txt[txt.index(head) + len(head): txt.rindex(';')])
    try:
        new = fetch()
    except Exception as e:
        print('新浪拉取失败，保留旧数据:', e)
        return 0
    old_rows = snap['rows']
    first = old_rows[0]['d']
    m = {r['d']: r for r in old_rows}
    added = 0
    for r in new:
        if r['d'] >= first:
            if r['d'] not in m:
                added += 1
            m[r['d']] = r
    rows = sorted(m.values(), key=lambda r: r['d'])
    if rows == old_rows:
        print('没有新数据，最后一天', rows[-1]['d'])
        return 0
    now = datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M')
    P.write_text('window.ZN_PUBLIC=true;window.ZN_SNAPSHOT=' + json.dumps({'fetched': now + ' 北京时间', 'rows': rows}, ensure_ascii=False, separators=(',', ':')) + ';', 'utf-8')
    print('更新完成：新增', added, '天，最后一天', rows[-1]['d'])
    return 0

if __name__ == '__main__':
    sys.exit(main())
