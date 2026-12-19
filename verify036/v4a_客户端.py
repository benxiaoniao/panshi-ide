# -*- coding: utf-8 -*-
# V4a 客户端：从磐石非阻塞服务取字节正文与重复头，逐字节比对后写结果文件
import json, sys, time, urllib.request

port = int(sys.argv[1])
expected = json.load(open("verify036/v4期望.json", encoding="utf-8"))["字节"]
result = {"bin": False, "头": False, "错": ""}


def fetch(path):
    last = None
    for _ in range(50):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=2) as r:
                return r.status, bytes(r.read()), list(r.headers.items())
        except Exception as e:  # 服务端泵循环可能还没起，重试
            last = e
            time.sleep(0.2)
    raise last


try:
    st, data, _ = fetch("/bin")
    got = list(data)
    result["bin"] = st == 200 and got == expected
    if st == 200 and got != expected:
        result["错"] = f"bin 不一致: 收 {len(got)}B 期望 {len(expected)}B 首 {got[:8]} vs {expected[:8]}"

    st2, _, pairs = fetch("/headers")
    cookies = [v for k, v in pairs if k.lower() == "set-cookie"]
    tag = [v for k, v in pairs if k.lower() == "x-tag"]
    result["头"] = st2 == 200 and sorted(cookies) == ["a=1", "b=2"] and tag == ["panshi"]
except Exception as e:
    result["错"] = repr(e)

json.dump(result, open("verify036/v4a结果.json", "w", encoding="utf-8"), ensure_ascii=False)
