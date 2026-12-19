# V2 · L-1 落地验证：进程模块回声管道 + stderr 分流 + 驱动 jishi lsp 全链路
# LSP 经 helpers/lsp行桥.js（Content-Length ↔ 行 JSON；L-13 落地后直连拆除）
# 运行：jishi verify036/v2_进程与LSP.jsh（cwd = IDE 根）
导入 进程
导入 json
导入 系统

令 失败数 = 0
函数 查(名, 好, 细节):
    全局 失败数
    如果 好:
        打印("PASS", 名, 细节)
    否则:
        失败数 += 1
        打印("FAIL", 名, 细节)

# ── ① 回声管道：写行/读行/在运行/终止/等待 ──────────────────────────
令 子 = 进程.启动("jishi", ["verify036/v2_回声子.jsh"])
查("进程.启动 返回句柄", 子 != 空, 文本(类型(子)))
进程.写行(子, "甲")
令 行1 = 进程.读行(子, 5)
查("进程.写行/读行 回声", 行1 == "收到:甲", 文本(行1))
进程.写行(子, "乙 with 空格")
令 行2 = 进程.读行(子, 5)
查("进程 第二轮回声", 行2 == "收到:乙 with 空格", 文本(行2))
查("进程.在运行 子还活着", 进程.在运行(子), "")
进程.终止(子)
令 码 = 进程.等待(子, 5)
查("进程.终止/等待 返回退出码", 码 != 空, 文本(码))

# ── ② 起不来 + stderr 分流 ─────────────────────────────────────────
令 坏 = 进程.启动("jishi", ["verify036/不存在的文件.jsh"])
令 码2 = 进程.等待(坏, 10)
查("起不来子进程退出码非零", 码2 != 空 与 码2 != 0, 文本(码2))
令 误 = 进程.读错误行(坏, 1)
查("stderr 分流有内容", 误 != 空 与 长度(误) > 0, 文本(误))

# ── ③ 驱动 jishi lsp（经行桥）：initialize → capabilities → shutdown → exit ──
令 lsp = 进程.启动("node", ["helpers/lsp行桥.js", "jishi", "lsp"])
查("lsp（行桥）进程起来了", lsp != 空, "")

函数 发(对象):
    进程.写行(lsp, json.转文本(对象))

函数 收响应(要id, 超时):
    # 行桥保证一行一条 JSON；服务器主动通知（无 id 或 id 不对）跳过
    当 真:
        令 行 = 进程.读行(lsp, 超时)
        如果 行 == 空:
            返回 空
        尝试:
            令 j = json.解析(行)
            如果 ("id" 在 j) 与 (j["id"] == 要id):
                返回 j
        捕获 异常 为 e:
            打印("[行桥输出非 JSON]", 行)
    返回 空

发({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"processId": 进程.进程号(), "rootUri": "file:///D:/code", "capabilities": {}}})
令 响 = 收响应(1, 10)
查("lsp initialize 有响应", 响 != 空, "")
如果 响 != 空:
    如果 "result" 在 响:
        如果 "capabilities" 在 响["result"]:
            令 caps = json.转文本(响["result"]["capabilities"])
            打印("LSP capabilities:", caps)
            查("lsp capabilities 非空", 长度(caps) > 10, 文本(长度(caps)) + " 字节")
        否则:
            查("lsp capabilities 存在", 假, json.转文本(响["result"]))
    否则:
        查("lsp initialize result 字段", 假, json.转文本(响))

发({"jsonrpc": "2.0", "id": 2, "method": "shutdown", "params": 空})
令 响2 = 收响应(2, 10)
查("lsp shutdown 有响应", 响2 != 空, "")
发({"jsonrpc": "2.0", "method": "exit"})
令 码3 = 进程.等待(lsp, 5)
查("lsp exit 退出码 0", 码3 == 0, 文本(码3))

打印("V2 结果 失败数 =", 失败数)
如果 失败数 > 0:
    抛出 运行期错误("V2 有 " + 文本(失败数) + " 条失败")
