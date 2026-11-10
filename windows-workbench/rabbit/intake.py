import hashlib
import io
import json
import mimetypes
import re
import threading
import urllib.parse
import urllib.request
import urllib.error
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

from .store import now


MAX_SOURCE = 512 * 2**20  # the most a single retrieved source may weigh


class PageText(HTMLParser):
    """The readable text and links of a page, leaving out markup that is not content.

    Site menus, the page banner and the page footer are left out as well: their words are the
    site's, not the source's, and they would otherwise turn into name candidates and research
    leads. A header or footer inside an article, main or section belongs to the content and stays.
    When the page marks its main content, only that is read. A list made of nothing but links to
    the same page in other languages is a menu too, wherever the page puts it.

    Line breaks in the markup are spaces, as a browser shows them; lines end where blocks do.
    """
    INERT = {"script", "style", "noscript", "svg", "template"}
    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
    CONTENT = {"article", "main", "section"}
    SITE_ROLES = {"navigation", "banner", "contentinfo", "search"}
    BLOCKS = {"p", "div", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "section", "article", "main", "aside",
              "header", "footer", "blockquote", "pre", "ul", "ol", "dl", "dt", "dd", "table", "caption", "figure", "figcaption"}

    def __init__(self, main_only=False):
        super().__init__()
        self.parts, self.links = [], []
        self.open = []  # (tag, leaves text out, is site furniture, is the main content, is a language link) per open element
        self.hidden = self.furniture = self.headline = self.main = self.language = self.pre = 0
        self.main_only = main_only
        self.lists = []  # open lists: where they start in parts and links, their items, language links and other text
        self.left_out_furniture = False
        self.in_title = False
        self.title = ""

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        # A hatnote ("This article is about…, for … see …") points around the site; it is not what the source says.
        furniture = (tag == "nav" or attributes.get("role") in self.SITE_ROLES or "hatnote" in (attributes.get("class") or "").split() or
                     (tag in {"header", "footer"} and not any(entry[0] in self.CONTENT for entry in self.open)))
        hides = tag in self.INERT or furniture
        main = tag == "main" or attributes.get("role") == "main"
        language = tag == "a" and bool(attributes.get("hreflang"))
        if tag not in self.VOID:
            self.open.append((tag, hides, furniture, main, language))
            self.hidden += hides
            self.furniture += furniture
            self.headline += tag == "h1"
            self.main += main
            self.language += language
            self.pre += tag == "pre"
        if tag == "title" and not self.hidden and not self.title:
            self.in_title = True
        if tag in {"ul", "ol"} and not self.hidden:
            self.lists.append({"depth": len(self.open), "parts": len(self.parts), "links": len(self.links),
                               "items": 0, "language": 0, "other": 0})
        elif self.lists and not self.hidden:
            self.lists[-1]["items"] += tag == "li"
            for entry in self.lists:
                entry["language"] += language
        if tag in self.BLOCKS:
            self.parts.append("\n")
        elif tag in {"td", "th"}:
            self.parts.append("\t")  # the cells of a row stay on its line, apart
        if tag == "a" and not self.hidden and not (self.main_only and not self.main):
            href = attributes.get("href", "")
            if href:
                self.links.append(href)

    def handle_endtag(self, tag):
        for index in range(len(self.open) - 1, -1, -1):
            if self.open[index][0] == tag:
                closing = self.open[index:]
                self.hidden -= sum(entry[1] for entry in closing)
                self.furniture -= sum(entry[2] for entry in closing)
                self.headline -= sum(entry[0] == "h1" for entry in closing)
                self.main -= sum(entry[3] for entry in closing)
                self.language -= sum(entry[4] for entry in closing)
                self.pre -= sum(entry[0] == "pre" for entry in closing)
                del self.open[index:]
                while self.lists and self.lists[-1]["depth"] > len(self.open):
                    self.close_list(self.lists.pop())
                break
        if tag == "title":
            self.in_title = False
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def close_list(self, entry):
        # Three or more items, each a link to this page in another language, and no other words: a language menu.
        if entry["items"] >= 3 and entry["language"] >= entry["items"] and not entry["other"]:
            del self.parts[entry["parts"]:]
            del self.links[entry["links"]:]
            self.left_out_furniture = True

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        outside = self.main_only and not self.main
        if (not self.hidden and not outside) or (self.headline and self.hidden == self.furniture):
            # the main headline is content wherever the page puts it
            if not self.language:
                for entry in self.lists:
                    entry["other"] += len(data.strip())
            self.parts.append(data if self.pre else re.sub(r"\s+", " ", data))
        elif (self.furniture or outside) and data.strip():
            self.left_out_furniture = True


def read_page(text):
    """A parsed page. When it marks its main content, only that is read, unless that turns out to be empty."""
    if re.search(r"<main[\s>]|role\s*=\s*[\"']main[\"']", text, re.I):
        parser = PageText(main_only=True)
        parser.feed(text)
        if any(part.strip() for part in parser.parts):
            return parser
    parser = PageText()
    parser.feed(text)
    return parser


def fetch(url, timeout=25):
    if urllib.parse.urlparse(url).scheme not in {"http", "https"}:
        raise ValueError("Use an http or https source URL.")
    request = urllib.request.Request(url, headers={"User-Agent": "RabbitHole/0.1 (research archive)",
                                                  "Accept": "text/html,application/pdf,*/*"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(MAX_SOURCE + 1)
            if len(raw) > MAX_SOURCE:
                raise ValueError(f"The source is larger than {MAX_SOURCE // 2**20} MB. Download it and add the file instead.")
            return raw, response.headers.get_content_type(), response.url, dict(response.headers)
    except urllib.error.HTTPError as error:
        message = f"Source retrieval failed (HTTP {error.code}: {error.reason})."
        error.close()
        raise ValueError(message) from None
    except (urllib.error.URLError, TimeoutError) as error:
        host = urllib.parse.urlparse(url).netloc
        if isinstance(getattr(error, "reason", error), TimeoutError):
            raise ValueError(f"{host} did not answer within {timeout} seconds. Try again later.") from None
        raise ValueError(f"Could not reach {host} ({getattr(error, 'reason', error)}). Check the address and your connection.") from None


def extract(raw, name, mime):
    extension = Path(name).suffix.lower()
    details = {"method": "text", "warnings": [], "links": []}
    pages = []
    if raw.startswith(b"%PDF") or extension == ".pdf":
        try:
            from pypdf import PdfReader
            pages = [p.extract_text() or "" for p in PdfReader(io.BytesIO(raw)).pages]
            details["method"] = "pypdf"
            if not any(p.strip() for p in pages):
                details["warnings"].append("Scanned PDF preserved. OCR is not configured; add a transcript or derived text.")
        except Exception as error:
            details["warnings"].append(f"PDF preserved; text extraction failed: {error}")
    elif extension in {".docx", ".odt", ".xlsx"}:
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                if extension == ".docx":
                    root = ElementTree.fromstring(archive.read("word/document.xml"))
                    pages = ["\n".join("".join(p.itertext()) for p in root.iter() if p.tag.endswith("}p"))]
                elif extension == ".odt":
                    root = ElementTree.fromstring(archive.read("content.xml"))
                    pages = ["\n".join("".join(p.itertext()) for p in root.iter() if p.tag.endswith("}p"))]
                else:
                    strings = []
                    if "xl/sharedStrings.xml" in archive.namelist():
                        root = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))
                        strings = ["".join(n.itertext()) for n in root]
                    for member in sorted(archive.namelist()):
                        if re.match(r"xl/worksheets/sheet\d+\.xml$", member):
                            root = ElementTree.fromstring(archive.read(member))
                            rows = []
                            for row in root.iter():
                                if row.tag.endswith("}row"):
                                    cells = []
                                    for cell in row:
                                        value = "".join("".join(part.itertext()) for part in cell if part.tag.endswith(("}v", "}is")))
                                        if cell.attrib.get("t") == "s" and value.isdigit():
                                            value = strings[int(value)]
                                        cells.append(value)
                                    rows.append("\t".join(cells))
                            pages.append("\n".join(rows))
            details["method"] = "office-xml"
        except Exception as error:
            details["warnings"].append(f"Original preserved; document extraction failed: {error}")
    elif mime.startswith(("image/", "audio/", "video/")) or b"\x00" in raw[:2048]:
        details["method"] = "preservation-only"
        details["warnings"].append("Original preserved. Add a transcript or derived text for searchable evidence; automated OCR/transcription is not configured.")
    else:
        text = raw.decode("utf-8-sig", errors="replace")
        if "html" in mime or extension in {".html", ".htm"}:
            parser = read_page(text)
            text = "\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())
            details.update(method="html, without site menus, banner and footer" if parser.left_out_furniture else "html",
                           links=parser.links, title=" ".join(parser.title.split()))
        pages = [text]
    segments, offset = [], 0
    for page, text in enumerate(pages, 1):
        for line, fragment in enumerate(text.splitlines(keepends=True), 1):
            if fragment.strip():
                start = offset + len(fragment) - len(fragment.lstrip())
                segments.append({"page": page, "line": line, "start": start,
                                 "end": offset + len(fragment.rstrip()), "text": fragment.strip()})
            offset += len(fragment)
        offset += 2
    text = "\n\n".join(pages)
    details["links"] = list(dict.fromkeys(details["links"] + [u.rstrip(".,;:!?") for u in re.findall(r'https?://[^\s<>"\])]+', text)]))
    return text, segments, details


class Intake:
    def __init__(self, store):
        self.store = store
        self.lock = threading.RLock()

    def ingest_url(self, investigation_id, url, operation_id=None):
        raw, mime, final_url, headers = fetch(url)
        name = urllib.parse.unquote(urllib.parse.urlparse(final_url).path.split("/")[-1]) or "webpage.html"
        return self.ingest(investigation_id, raw, name, mime, url=final_url,
                           operation_id=operation_id, acquisition={"requested_url": url, "headers": headers})

    def ingest(self, investigation_id, raw, name, mime=None, url="", operation_id=None, acquisition=None):
        if self.store.get(investigation_id)["kind"] != "investigation":
            raise ValueError("Choose an investigation first.")
        with self.lock, self.store.transaction():
            digest = hashlib.sha256(raw).hexdigest()
            for existing in self.store.list("artifact", investigation_id):
                if existing["sha256"] == digest and existing.get("url", "") == url:
                    self.store.create("acquisition", investigation_id, title="Source acquired again",
                        artifact_id=existing["id"], sha256=digest, url=url, acquired_at=now(),
                        operation_id=operation_id, duplicate=True)
                    return {**existing, "duplicate": True}
            blob = self.store.blobs / digest
            if not blob.exists():
                blob.write_bytes(raw)
            if mime and not re.fullmatch(r"[\w.+-]+/[\w.+-]+", mime):
                mime = None  # not a media type; fall back to the file name
            mime = mime or mimetypes.guess_type(name)[0] or "application/octet-stream"
            text, segments, extraction = extract(raw, name, mime)
            artifact = self.store.create("artifact", investigation_id,
                title=extraction.get("title") or name, filename=name, mime=mime, sha256=digest,
                size=len(raw), url=url, text=text, segments=segments, extraction=extraction,
                acquisition=acquisition or {"method": "user import"}, operation_id=operation_id,
                source_group=url or digest, status="source-documented" if text else "preserved")
            self.derive(artifact)
            return artifact

    def derive(self, artifact):
        iid, text = artifact["investigation_id"], artifact["text"]
        old_entities = {e["name"].casefold(): e for e in self.store.list("entity", iid)}
        names, counts = {}, {}
        pattern = r"\b(?:[A-Z][\w’-]+(?: +(?:of|the|and|de))? +){1,4}[A-Z][\w’-]+\b|\b[A-Z][A-Z0-9-]{2,}\b"  # a tab parts two cells
        for match in re.finditer(pattern, text):
            name = re.sub(r"\s+", " ", match.group()).strip()
            names.setdefault(name.casefold(), (name, match.start(), match.end()))
            counts[name.casefold()] = counts.get(name.casefold(), 0) + 1
        for key, (name, start, end) in names.items():
            entity = old_entities.get(key)
            if not entity:
                entity = self.store.create("entity", iid, name=name, title=name,
                    entity_type="unclassified", aliases=[], status="unresolved",
                    description="Name candidate found by text extraction; identity is not resolved.")
                old_entities[key] = entity
            self.store.create("relationship", iid, source=artifact["id"], target=entity["id"],
                relation="mentions", status="source-documented", artifact_id=artifact["id"], occurrences=counts[key],
                anchor=self.anchor(artifact, start, end), derivation="literal name occurrence")
        for segment in artifact["segments"]:
            # Sentences are source assertions, never independently verified conclusions.
            for match in re.finditer(r"(?:[^.!?\n]|[.!?](?!\s|$))+(?:[.!?](?=\s|$)|$)", segment["text"]):
                statement = match.group().strip()
                if len(statement) < 45 or len(statement) > 1600:
                    continue
                start = segment["start"] + match.start() + len(match.group()) - len(match.group().lstrip())
                self.store.create("claim", iid, title=statement[:100], statement=statement,
                    status="source-documented", artifact_id=artifact["id"],
                    anchor=self.anchor(artifact, start, start + len(statement)),
                    rationale="This passage occurs in the source. Its truth has not been independently established.",
                    method="sentence candidate", evidence=[], challenges=[])
        for match in re.finditer(r"\b(?:1[5-9]\d{2}|20\d{2})(?:-\d{2}-\d{2})?\b", text):
            self.store.create("event", iid, title=self.context(text, match.start(), match.end()),
                date=match.group(), precision="day" if len(match.group()) == 10 else "year",
                artifact_id=artifact["id"], anchor=self.anchor(artifact, match.start(), match.end()),
                status="source-documented", interpretation="Date mention; event meaning needs review.")
        for match in re.finditer(r"(?<![\d.])(-?\d{1,2}\.\d{2,})\s*[,;]\s*(-?\d{1,3}\.\d{2,})(?![\d.])", text):
            lat, lon = map(float, match.groups())
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                self.store.create("location", iid, title=match.group(), latitude=lat, longitude=lon,
                    artifact_id=artifact["id"], anchor=self.anchor(artifact, match.start(), match.end()),
                    status="unresolved", description="Coordinate candidate; geographic interpretation needs review.")

    @staticmethod
    def context(text, start, end):
        """The sentence a date stands in, not the whole line: a long citation is cut to the words around its date."""
        first = max(0, text.rfind("\n", 0, start) + 1)
        last = min(len(text), text.find("\n", end) if "\n" in text[end:] else end + 100)
        if last - first <= 180:
            return text[first:last]
        left = max(first, start - 90)
        left = max((text.rfind(mark, left, start) + len(mark) for mark in (". ", "; ", "? ", "! ") if text.rfind(mark, left, start) >= 0), default=left)
        right = min(last, max(end + 90, left + 180))
        stop = min((text.find(mark, end, right) + 1 for mark in (". ", "; ", "? ", "! ") if text.find(mark, end, right) >= 0), default=right)
        return ("" if left == first else "… ") + text[left:stop].strip() + ("" if stop >= last else " …")

    @staticmethod
    def anchor(artifact, start, end):
        segment = next((s for s in artifact["segments"] if s["start"] <= start <= s["end"]), {})
        return {"start": start, "end": end, "page": segment.get("page"),
                "line": segment.get("line"), "quote": artifact["text"][start:end]}

    def add_transcript(self, artifact_id, text):
        original = self.store.get(artifact_id)
        derived = self.ingest(original["investigation_id"], text.encode(), original["filename"] + ".transcript.txt",
                              "text/plain", acquisition={"method": "user-supplied transcript", "original_id": artifact_id})
        self.store.create("relationship", original["investigation_id"], source=derived["id"], target=artifact_id,
                          relation="transcript_of", status="user-supplied", artifact_id=derived["id"],
                          derivation="User supplied; fidelity to original has not been verified.")
        return derived

    def reextract(self, artifact_id):
        original = self.store.get(artifact_id)
        raw = (self.store.blobs / original["sha256"]).read_bytes()
        text, segments, details = extract(raw, original["filename"], original["mime"])
        if not text.strip():
            raise ValueError("No text could be extracted with the available parsers. The original is preserved; attach a transcript instead.")
        derived = self.ingest(original["investigation_id"], text.encode(), original["filename"] + ".extracted.txt",
            "text/plain", acquisition={"method": "re-extraction", "original_id": artifact_id,
                                       "parser": details, "original_segments": segments})
        if derived.get("duplicate"):
            raise ValueError("Extracting again gave the same text as before, so nothing new was added.")
        self.store.create("relationship", original["investigation_id"], source=derived["id"], target=artifact_id,
            relation="extracted_from", status="source-documented", artifact_id=derived["id"],
            derivation="Parser-generated text derivative. Original and earlier findings are preserved.")
        return derived
