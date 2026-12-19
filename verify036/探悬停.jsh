# 独立探针：直接驱动 行桥+jishi lsp，对样例文件做 didOpen+hover，验证服务端悬停行为
导入 进程
导入 json
导入 时间
导入 编码
导入 文件

函数 文件URI(绝对路径):
    令 统一 = 绝对路径.替换("\\", "/")
    令 bs = 编码.文本字节(统一)
    令 出 = "file:///"
    遍历 b 在 bs:
        如果 (b >= 48 与 b <= 57) 或 (b >= 65 与 b <= 90) 或 (b >= 97 与 b <= 122) 或 b == 47 或 b == 58 或 b == 45 或 b == 46 或 b == 95:
            出 = 出 + 字符(b)
        否则:
            出 = 出 + "%" + 编码.十六进制编码([b])
    返回 出

令 lsp = 进程.启动("node", ["helpers/lsp行桥.js", "jishi", "lsp"])
函数 发(报):
    进程.写行(lsp, json.转文本(报))

函数 收响应(要id, 超时秒):
    令 截止 = 时间.高精度时间() + 超时秒
    当 时间.高精度时间() < 截止:
        令 行 = 进程.读行(lsp, 0.3)
        如果 行 == 空:
            继续
        尝试:
            令 j = json.解析(行)
            如果 ("id" 在 j) 与 (j["id"] == 要id):
                返回 j
        捕获 异常 为 e:
            继续
    抛出 运行期错误("响应超时")

令 id = 1
发({"jsonrpc": "2.0", "id": id, "method": "initialize", "params": {"processId": 进程.进程号(), "rootUri": "file:///D:/code", "capabilities": {}}})
令 响 = 收响应(id, 15)
打印("initialize OK, capabilities 键数:", 长度(响["result"]["capabilities"]))
id += 1
发({"jsonrpc": "2.0", "method": "initialized", "params": {}})

令 文 = 文件.读文本("examples/基石样例/你好.jsh")
令 uri = 文件URI("D:/code/磐石 IDE/examples/基石样例/你好.jsh")
打印("URI:", uri)
发({"jsonrpc": "2.0", "method": "textDocument/didOpen", "params": {"textDocument": {"uri": uri, "languageId": "jishi", "version": 1, "text": 文}}})

# 悬停 打招呼（0基 行1 字3）
id += 1
发({"jsonrpc": "2.0", "id": id, "method": "textDocument/hover", "params": {"textDocument": {"uri": uri}, "position": {"line": 1, "character": 3}}})
令 h = 收响应(id, 5)
打印("hover(打招呼):", json.转文本(h["result"])[:200])

# 悬停 时间.现在（0基 行4，'现在' 第二次出现在约字14）
id += 1
发({"jsonrpc": "2.0", "id": id, "method": "textDocument/hover", "params": {"textDocument": {"uri": uri}, "position": {"line": 4, "character": 15}}})
令 h2 = 收响应(id, 5)
打印("hover(时间.现在):", json.转文本(h2["result"])[:200])

进程.终止(lsp)
打印("探针完成")
