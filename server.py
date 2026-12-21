"""Parallax: a reader for state rules and regulations, with AI question answering.

Run:
    .venv/bin/python server.py
then open http://127.0.0.1:8765

The reader and search work with no credentials. The Ask AI panel calls the
Claude API and needs credentials in the environment (see README.md).
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import anthropic

ROOT = Path(__file__).resolve().parent
WEB = ROOT  # the static site sits at the repository root so GitHub Pages can serve it
DATA = ROOT / "data"
PORT = int(os.environ.get("PORT", "8765"))
MODEL = os.environ.get("RULEBOOK_MODEL", "claude-opus-5-5")

MAX_QUESTION_CHARS = 4000
MAX_TURNS = 24

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
}

INSTRUCTIONS = """You answer questions inside Parallax, a reader for Indian rules and regulations. The person asking has one set of rules open in the reader, and its text is reproduced in full after these instructions. They are typically a lawyer, a compliance officer, a contractor or a law student, and they will check what you say against the text, so every statement about what the rules require has to be traceable to a specific provision.

Answer from the text below and nothing else. If the text does not answer the question, say so plainly, and point to the nearest provision that is relevant if there is one. Do not fill gaps from your general knowledge of Indian law. If a fact from outside the text is needed to make sense of the answer (for example, what the parent Act says), you may mention it in one sentence, clearly marked as coming from outside these rules and as something to verify.

Cite the provision for each point in square brackets, in exactly these forms, because the reader turns them into links: [Rule 34], [Rule 39(1)(b)], [Schedule VI], [Form XIV]. Put one provision in each pair of brackets. When you quote, quote exactly, including any misprint in the original, and keep quotations short.

About the text: {about} Say this in a short closing sentence only when the answer turns on something amendments commonly change, such as a fee, a monetary limit, a threshold number or a form. The source has misprints; where one affects the meaning, point it out instead of silently correcting it. Schedules are given as plain text, so their tables may be hard to read; if you cannot read a table value with confidence, say that and refer the person to the schedule. Forms are listed by name only.

Write for someone who wants the answer first: lead with it in a sentence or two, then give the supporting provisions. Use plain paragraphs, with a short bulleted list when the rules themselves set out a list of requirements. You can use **bold** and bullet lists; do not use headings or tables. The reader already shows a notice that this is not legal advice, so do not add disclaimers of your own."""


def load_library():
    library = json.loads((DATA / "library.json").read_text())
    docs = {}
    for meta in library["instruments"]:
        docs[meta["id"]] = (meta, json.loads((DATA / meta["file"]).read_text()))
    return docs


def document_text(meta, doc):
    """The full text of one instrument, as given to the model.

    This string must be identical on every request so the prompt cache is reused.
    """
    out = [meta["title"], ("Made under: " + meta["parentAct"]) if meta.get("parentAct") else meta.get("citation", ""), ""]
    parts = {p["n"]: p for p in doc["parts"]}
    chapters = {c["n"]: c for c in doc["chapters"]}
    last_part = last_chapter = None
    for rule in doc["rules"]:
        if rule["part"] != last_part:
            last_part = rule["part"]
            p = parts[last_part]
            out.append("\n%s. %s" % (p["label"].upper(), p["title"]))
        if rule["chapter"] != last_chapter:
            last_chapter = rule["chapter"]
            c = chapters[last_chapter]
            out.append("\n%s. %s\n" % (c["label"].upper(), c["title"]))
        out.append("%s %s. %s" % ("Section" if meta.get("kind") == "act" else "Rule", rule["n"], rule["heading"]))
        for block in rule["blocks"]:
            out.append(block["text"])
        out.append("")
    out.append("\nSCHEDULES\n")
    for annex in doc["annexes"]:
        if annex["kind"] == "schedule" and annex["text"]:
            out.append("%s. %s %s" % (annex["label"].upper(), annex["title"], annex["see"]))
            out.append(annex["text"])
            out.append("")
    out.append("\nFORMS (names only)\n")
    for annex in doc["annexes"]:
        if annex["kind"] == "form":
            out.append("%s. %s %s" % (annex["label"], annex["title"], annex["see"]))
    return "\n".join(out)


DOCS = load_library()
DOC_TEXT = {doc_id: document_text(meta, doc) for doc_id, (meta, doc) in DOCS.items()}


def clean_messages(raw):
    """Validate the conversation sent by the browser."""
    if not isinstance(raw, list) or not raw:
        raise ValueError("No question was sent.")
    messages = []
    for item in raw[-MAX_TURNS:]:
        role = item.get("role") if isinstance(item, dict) else None
        content = item.get("content") if isinstance(item, dict) else None
        if role not in ("user", "assistant") or not isinstance(content, str) or not content.strip():
            raise ValueError("The conversation was not in the expected format.")
        messages.append({"role": role, "content": content.strip()[:MAX_QUESTION_CHARS]})
    while messages and messages[0]["role"] != "user":
        messages.pop(0)
    if not messages or messages[-1]["role"] != "user":
        raise ValueError("No question was sent.")
    return messages


def answer(doc_id, messages):
    """Yield events for one answer: text chunks, then done or error."""
    try:
        client = anthropic.Anthropic()
        with client.beta.messages.stream(
            model=MODEL,
            max_tokens=64000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            thinking={"type": "adaptive"},
            output_config={"effort": "medium"},
            system=[
                {"type": "text", "text": INSTRUCTIONS.replace(
                    "{about}", "%s %s" % (DOCS[doc_id][0]["textVersion"], DOCS[doc_id][0]["statusNote"]))},
                {"type": "text", "text": DOC_TEXT[doc_id], "cache_control": {"type": "ephemeral"}},
            ],
            messages=messages,
        ) as stream:
            for text in stream.text_stream:
                yield {"type": "text", "text": text}
            final = stream.get_final_message()
        if final.stop_reason == "refusal":
            yield {"type": "error", "message": "The model declined to answer this question."}
        elif final.stop_reason == "max_tokens":
            yield {"type": "error", "message": "The answer was cut off because it ran too long."}
        usage = final.usage
        yield {"type": "done", "model": final.model,
               "cached": getattr(usage, "cache_read_input_tokens", 0) or 0}
    except anthropic.AuthenticationError:
        yield {"type": "error", "code": "credentials",
               "message": "The Claude API rejected the credentials this server is using."}
    except anthropic.PermissionDeniedError:
        yield {"type": "error", "message": "These credentials are not allowed to use this model."}
    except anthropic.RateLimitError:
        yield {"type": "error", "message": "The Claude API is rate limiting requests. Try again in a minute."}
    except anthropic.BadRequestError as e:
        yield {"type": "error", "message": "The Claude API rejected the request: %s" % e.message}
    except anthropic.APIStatusError as e:
        yield {"type": "error", "message": "The Claude API returned an error (%s). Try again." % e.status_code}
    except anthropic.APIConnectionError:
        yield {"type": "error", "message": "Could not reach the Claude API. Check the internet connection."}
    except (anthropic.AnthropicError, TypeError):
        # Raised before any request is sent when no credentials can be found.
        yield {"type": "error", "code": "credentials",
               "message": "AI answers are not set up yet: this server has no Claude API credentials."}


class Handler(BaseHTTPRequestHandler):
    server_version = "Parallax/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            path = "/index.html"
        base = DATA if path.startswith("/data/") else WEB
        rel = path[len("/data/"):] if base is DATA else path.lstrip("/")
        target = (base / rel).resolve()
        if base not in target.parents or not target.is_file() or target.suffix not in CONTENT_TYPES:
            self.send_json(404, {"error": "Not found"})
            return
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", CONTENT_TYPES[target.suffix])
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/api/ask":
            self.send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length > 200_000:
                raise ValueError("The request was too large.")
            payload = json.loads(self.rfile.read(length) or b"{}")
            doc_id = payload.get("instrument")
            if doc_id not in DOCS:
                raise ValueError("Unknown set of rules.")
            messages = clean_messages(payload.get("messages"))
        except (ValueError, json.JSONDecodeError) as e:
            self.send_json(400, {"error": str(e)})
            return

        # Stream newline-delimited JSON; the connection closes when the answer ends.
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            for event in answer(doc_id, messages):
                self.wfile.write((json.dumps(event) + "\n").encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass  # the reader closed the panel or navigated away


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("Parallax is running at http://127.0.0.1:%d" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
