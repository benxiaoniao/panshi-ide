"""最小 LSP 服务器（测试夹具，不是产品代码）。

用途：在没有 rust-analyzer / pyright 等真语言服务器的机器上，也能端到端验证
磐石 IDE 的多语言 LSP 客户端（分帧、会话隔离、didOpen、诊断推送、悬停、跳转）。

行为：
  initialize      → 声明 hover / definition / 增量同步
  didOpen         → 对含「缺陷」的行 publishDiagnostics（severity=1）
  hover           → 固定文案
  definition      → 指回文件首字符
  其他请求        → result: null
"""
import json
import sys


def read_message():
    headers = {}
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, _, value = line.decode("utf-8", "replace").partition(":")
        headers[key.strip().lower()] = value.strip()
    length = int(headers.get("content-length", 0))
    if length <= 0:
        return None
    return json.loads(sys.stdin.buffer.read(length).decode("utf-8"))


def send(obj):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(data))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def main():
    while True:
        msg = read_message()
        if msg is None:
            return
        method = msg.get("method")
        mid = msg.get("id")
        params = msg.get("params") or {}

        if method == "initialize":
            send({"jsonrpc": "2.0", "id": mid, "result": {"capabilities": {
                "hoverProvider": True,
                "definitionProvider": True,
                "documentSymbolProvider": True,
                "textDocumentSync": 1,
            }}})
        elif method == "initialized":
            continue
        elif method == "textDocument/didOpen":
            doc = params["textDocument"]
            diags = []
            for i, line in enumerate(doc.get("text", "").splitlines()):
                if "缺陷" in line:
                    diags.append({
                        "range": {"start": {"line": i, "character": 0},
                                  "end": {"line": i, "character": len(line)}},
                        "severity": 1,
                        "message": "夹具：这一行有缺陷",
                        "code": "F001",
                    })
            send({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics",
                  "params": {"uri": doc["uri"], "diagnostics": diags}})
        elif method == "textDocument/didChange":
            continue
        elif method == "textDocument/hover":
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "contents": {"kind": "markdown", "value": "**夹具语言**：悬停来自最小 LSP 服务器"}}})
        elif method == "textDocument/definition":
            uri = params["textDocument"]["uri"]
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "uri": uri,
                "range": {"start": {"line": 0, "character": 0},
                          "end": {"line": 0, "character": 1}}}})
        elif method == "textDocument/documentSymbol":
            send({"jsonrpc": "2.0", "id": mid, "result": [
                {"name": "夹具符号", "kind": 12,
                 "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 1}},
                 "selectionRange": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 1}}}]})
        elif method == "shutdown":
            send({"jsonrpc": "2.0", "id": mid, "result": None})
        elif method == "exit":
            return
        elif mid is not None:
            send({"jsonrpc": "2.0", "id": mid, "result": None})


if __name__ == "__main__":
    main()
