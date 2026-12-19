# 直接驱动 行桥+jishi dap：launch 调试样例.jsh，看适配器是否响应
导入 进程
导入 json
导入 时间

令 lsp = 进程.启动("node", ["helpers/lsp行桥.js", "jishi", "dap"])
函数 发(报):
    进程.写行(lsp, json.转文本(报))

函数 收响应(要id, 超时秒):
    令 截止 = 时间.高精度时间() + 超时秒
    当 时间.高精度时间() < 截止:
        令 行 = 进程.读行(lsp, 0.3)
        如果 行 == 空:
            如果 非 进程.在运行(lsp):
                打印("[适配器已退出]")
                返回 空
            继续
        尝试:
            令 j = json.解析(行)
            如果 ("request_seq" 在 j) 与 (j["request_seq"] == 要id):
                返回 j
            打印("[事件/其他]", json.转文本(j)[:150])
        捕获 异常 为 e:
            打印("[非 JSON]", 行[:150])
    抛出 运行期错误("超时等响应 " + 文本(要id))

发({"seq": 1, "type": "request", "id": 1, "command": "initialize", "arguments": {"adapterID": "探"}})
令 响 = 收响应(1, 15)
打印("initialize:", 响["success"])

发({"seq": 2, "type": "request", "id": 2, "command": "launch", "arguments": {"program": "D:\\code\\磐石 IDE\\tests\\面板样例\\调试样例.jsh"}})
打印("launch 已发，等响应…")
令 响2 = 收响应(2, 15)
打印("launch:", json.转文本(响2)[:200])

发({"seq": 3, "type": "request", "id": 3, "command": "configurationDone", "arguments": {}})
打印("configurationDone 已发，等响应…")
令 响3 = 收响应(3, 15)
打印("configurationDone:", json.转文本(响3)[:120])

# 收事件 5 秒看流程
令 截止 = 时间.高精度时间() + 5
当 时间.高精度时间() < 截止:
    令 行 = 进程.读行(lsp, 0.3)
    如果 行 == 空:
        继续
    打印("[流]", 行[:160])
进程.终止(lsp)
打印("探针完成")
