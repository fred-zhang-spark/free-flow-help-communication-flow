# Minimal static server for the FreeFlow prototype.
# Serves this file's own directory explicitly (avoids os.getcwd(), which is
# blocked for launcher processes without Documents-folder permission on macOS).
import functools
import http.server
import os
import socketserver

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = 8742

class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    # Dev server: force revalidation so code edits always reach the browser.
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

Handler = functools.partial(NoCacheHandler, directory=ROOT)
# Threading so a large model-file transfer doesn't block page assets.
socketserver.ThreadingTCPServer.allow_reuse_address = True
socketserver.ThreadingTCPServer.daemon_threads = True
with socketserver.ThreadingTCPServer(("127.0.0.1", PORT), Handler) as httpd:
    print(f"Serving {ROOT} at http://127.0.0.1:{PORT}")
    httpd.serve_forever()
