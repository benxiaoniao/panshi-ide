# -*- coding: utf-8 -*-
# V4b 流式服务器（python）：/流 三行间隔 0.3s；/sse 三条事件间隔 0.3s；端口从 argv 取
import http.server, sys, time
from urllib.parse import unquote

PORT = int(sys.argv[1])


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = unquote(self.path)
        if path == "/流":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("X-Test", "panshi")
            self.end_headers()
            for i in range(3):
                self.wfile.write(f"第{i + 1}行\n".encode("utf-8"))
                self.wfile.flush()
                time.sleep(0.3)
            self.wfile.write("末行\n".encode("utf-8"))
            self.wfile.flush()
        elif path == "/sse":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for i in range(3):
                self.wfile.write(f"id: {i}\nevent: 通知\ndata: 事件{i}\n\n".encode("utf-8"))
                self.wfile.flush()
                time.sleep(0.3)
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()

    def log_message(self, *a):
        pass


http.server.HTTPServer(("127.0.0.1", PORT), H).serve_forever()
