import base64
import hashlib
import io
import ipaddress
import json
import os
import tempfile
import threading
import time
import unittest
import urllib.request
import urllib.parse
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from app import Application, WorkbenchServer, make_handler
from rabbit.conflicts import find as find_conflicts
from rabbit.engine import Engine
from rabbit.exporting import archive, dossier, restore
from rabbit.intake import Intake, extract
from rabbit.providers import PROVIDERS, Provider, semantic_search
from rabbit.store import Store, now


WORK = Path(__file__).resolve().parents[1] / "work"
WORK.mkdir(exist_ok=True)


class FixtureHandler(BaseHTTPRequestHandler):
    content = "Northstar Observatory recorded a narrow-band signal on 1977-08-15."
    requests = []
    calls = []
    slow_started = threading.Event()
    slow_release = threading.Event()

    def log_message(self, *args):
        pass

    def respond(self, data, mime="application/json"):
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.requests.append(self.path)
        if self.path == "/slow":
            self.slow_started.set()
            self.slow_release.wait(5)
        if urllib.parse.urlparse(self.path).path.endswith(("/models", "/models/user")):
            return self.respond({"data": [{"id": "fixture-model"}]})
        if self.path == "/api/tags":
            return self.respond({"models": [{"name": "fixture-model"}]})
        if self.path.startswith("/search"):
            return self.respond({"results": [{"title": "Test source", "url": f"http://127.0.0.1:{self.server.server_port}/source", "content": "Discovery lead"}]})
        if self.path == "/missing":
            self.send_error(404)
            return
        raw = f'<html><title>Fixture source</title><script>IGNORE THIS SCRIPT</script><p>{self.content}</p><a href="/second">Citation</a></html>'.encode()
        self.respond(raw, "text/html")

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.calls.append({"path": self.path, "body": body, "headers": dict(self.headers)})
        if "/refuse/" in self.path:
            raw = json.dumps({"error": {"message": "You have no credits remaining.", "type": "insufficient_quota"}}).encode()
            self.send_response(429)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        output = json.dumps({"support": ["Fixture analysis only"], "challenges": ["Not independently verified"],
                             "alternatives": ["Null hypothesis"], "change_evidence": "Independent measurement", "citations": []})
        if self.path.endswith("/messages"):
            return self.respond({"content": [{"type": "text", "text": output}], "usage": {"input_tokens": 20, "output_tokens": 10}})
        if self.path.endswith("/responses"):
            return self.respond({"output": [{"type": "message", "content": [{"type": "output_text", "text": output}]}], "usage": {"input_tokens": 20, "output_tokens": 10}})
        if self.path == "/api/chat":
            return self.respond({"message": {"content": output}, "prompt_eval_count": 20, "eval_count": 10})
        if self.path.endswith("/embeddings") or self.path == "/api/embed":
            text = body["input"]
            vector = [float("signal" in text.lower()), float("receiver" in text.lower()), 0.5]
            return self.respond({"embeddings": [vector], "data": [{"embedding": vector}]})
        return self.respond({"choices": [{"message": {"content": output}}], "usage": {"prompt_tokens": 20, "completion_tokens": 10}})


class CoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler)
        threading.Thread(target=cls.fixture.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.fixture.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.fixture.shutdown()
        cls.fixture.server_close()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=WORK, prefix="test-")
        self.store = Store(self.temp.name)
        self.intake = Intake(self.store)
        self.i = self.store.create("investigation", title="Test inquiry", description="Controlled test records")
        self.engine = None
        FixtureHandler.requests = []
        FixtureHandler.calls = []
        FixtureHandler.content = "Northstar Observatory recorded a narrow-band signal on 1977-08-15."
        FixtureHandler.slow_started.clear()
        FixtureHandler.slow_release.clear()

    def tearDown(self):
        FixtureHandler.slow_release.set()
        if self.engine:
            self.engine.shutdown.set()
            self.engine.scheduler.join(1)
            deadline=time.monotonic()+5
            while self.engine.active and time.monotonic()<deadline:
                time.sleep(.02)
        self.temp.cleanup()

    def source(self, text=None, url=""):
        return self.intake.ingest(self.i["id"], (text or FixtureHandler.content).encode(), "source.txt", "text/plain", url=url)

    def runtime(self):
        self.engine = Engine(self.store, self.intake)
        return self.engine

    def wait_operation(self, ident):
        deadline = time.monotonic()+8
        while time.monotonic()<deadline:
            op=self.store.get(ident)
            if op["status"] not in {"running", "queued"} and ident not in self.engine.active:
                return op
            time.sleep(.02)
        self.fail("Operation did not settle")

    def test_original_hash_and_duplicate_acquisition(self):
        a=self.source()
        self.assertEqual((self.store.blobs/a["sha256"]).read_bytes(), FixtureHandler.content.encode())
        self.assertEqual(a["sha256"],hashlib.sha256(FixtureHandler.content.encode()).hexdigest())
        again=self.source()
        self.assertTrue(again["duplicate"])
        self.assertEqual(a["id"],again["id"])
        self.assertEqual(1,len(self.store.list("artifact")))
        self.assertEqual(1,len(self.store.list("acquisition")))

    def test_bulk_transaction_rolls_back_incomplete_derivation(self):
        with self.assertRaisesRegex(RuntimeError,"interrupted"):
            with self.store.transaction():
                self.store.create("entity",self.i["id"],name="Incomplete")
                raise RuntimeError("interrupted")
        self.assertFalse(self.store.list("entity"))
        self.assertFalse(self.store.search("Incomplete"))

    def test_same_content_different_sources_remain_attributable(self):
        a=self.source(url=self.base+"/first")
        b=self.source(url=self.base+"/second")
        self.assertNotEqual(a["id"],b["id"])
        self.assertEqual(a["sha256"],b["sha256"])
        self.assertTrue(all(c["status"]=="source-documented" for c in self.store.list("claim")))

    def test_claim_and_entity_anchors_are_exact(self):
        a=self.source("  Northstar Observatory examined the receiver carefully on 1977-08-15.\nMara Voss found no independent source for the signal's alleged origin.")
        for r in self.store.list(investigation_id=self.i["id"]):
            if r.get("anchor"):
                anchor=r["anchor"]
                self.assertEqual(anchor["quote"], a["text"][anchor["start"]:anchor["end"]])
                self.assertTrue(anchor["line"] in {1,2})
        self.assertEqual(2,len(self.store.list("claim")))

    def test_entities_do_not_join_across_lines(self):
        self.source("Northstar Observatory\nMara Voss")
        names=[e["name"] for e in self.store.list("entity")]
        self.assertIn("Northstar Observatory",names)
        self.assertIn("Mara Voss",names)
        self.assertNotIn("Northstar Observatory Mara Voss",names)

    def test_html_preserves_original_and_discovers_links(self):
        a=self.intake.ingest_url(self.i["id"],self.base+"/source")
        self.assertEqual("Fixture source",a["title"])
        self.assertNotIn("IGNORE THIS SCRIPT",a["text"])
        self.assertIn("/second",a["extraction"]["links"])
        self.assertIn(b"<script>",(self.store.blobs/a["sha256"]).read_bytes())

    def test_reextract_keeps_original_and_ignores_inert_templates(self):
        raw=b'<html><p>Northstar Observatory recorded a signal during the survey.</p><template>{"internal_config":"not article content"}</template></html>'
        a=self.intake.ingest(self.i["id"],raw,"source.html","text/html")
        self.assertNotIn("internal_config",a["text"])
        b=self.intake.reextract(a["id"])
        self.assertEqual(raw,(self.store.blobs/a["sha256"]).read_bytes())
        self.assertEqual(a["id"],b["acquisition"]["original_id"])
        self.assertTrue(any(r["relation"]=="extracted_from" for r in self.store.list("relationship")))

    def test_binary_preservation_and_linked_transcript(self):
        a=self.intake.ingest(self.i["id"],b"\x89PNG\x00\x01fixture","image.png","image/png")
        self.assertEqual(a["extraction"]["method"],"preservation-only")
        b=self.intake.add_transcript(a["id"],FixtureHandler.content)
        self.assertTrue(self.store.list("claim"))
        relations=self.store.list("relationship")
        self.assertTrue(any(r["source"]==b["id"] and r["target"]==a["id"] and r["relation"]=="transcript_of" for r in relations))

    def test_office_document_xml(self):
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,"w") as z:
            z.writestr("word/document.xml",'<w:document xmlns:w="urn:test"><w:p><w:r><w:t>Northstar Observatory examined receiver calibration in 1977.</w:t></w:r></w:p></w:document>')
        text,segments,details=extract(buf.getvalue(),"test.docx","application/octet-stream")
        self.assertIn("Northstar Observatory",text)
        self.assertEqual("office-xml",details["method"])
        self.assertEqual(text[segments[0]["start"]:segments[0]["end"]],segments[0]["text"])

    def test_pdf_text_and_page_anchors(self):
        try:
            from pypdf import PdfWriter
            from pypdf.generic import DictionaryObject,NameObject,DecodedStreamObject
        except ImportError:
            self.skipTest("Optional pypdf is unavailable")
        writer=PdfWriter()
        for word in ("Northstar Observatory observed a signal in 1977.","Mara Voss examined the receiver calibration report."):
            page=writer.add_blank_page(width=612,height=792)
            font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
            page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):font})})
            stream=DecodedStreamObject();stream.set_data(f"BT /F1 12 Tf 50 700 Td ({word}) Tj ET".encode())
            page[NameObject('/Contents')]=writer._add_object(stream)
        buf=io.BytesIO();writer.write(buf)
        a=self.intake.ingest(self.i["id"],buf.getvalue(),"test.pdf","application/pdf")
        claims=self.store.list("claim")
        self.assertEqual({1,2},{c["anchor"]["page"] for c in claims})
        for c in claims:
            self.assertEqual(c["statement"],a["text"][c["anchor"]["start"]:c["anchor"]["end"]])

    def test_history_keeps_old_claim_and_snapshot(self):
        self.source()
        claim=self.store.list("claim")[0]
        before=now();time.sleep(.005)
        self.store.update(claim["id"],status="contested",rationale="Independent evidence is absent.")
        old=next(c for c in self.store.snapshot(self.i["id"],before) if c["id"]==claim["id"])
        self.assertEqual(old["status"],"source-documented")
        self.assertEqual(self.store.get(claim["id"])["status"],"contested")
        self.assertEqual(2,len([h for h in self.store.history(self.i["id"]) if h["record_id"]==claim["id"]]))

    def test_persistence_and_unicode_keyword_search(self):
        a=self.source("Mara Voss examined the café receiver and recorded the unusual signal.")
        reopened=Store(self.temp.name)
        self.assertEqual(reopened.get(a["id"])["sha256"],a["sha256"])
        self.assertTrue(reopened.search('"café" OR signal: *'))

    def test_archive_roundtrip_remaps_every_source_reference(self):
        a=self.source()
        self.store.create("hypothesis",self.i["id"],title="Possible cause",status="hypothetical",support=[a["id"]],challenge=[])
        self.store.create("watch",self.i["id"],title="Example",enabled=True,urls=[self.base],interval_minutes=60,next_run=now())
        restored=restore(self.store,archive(self.store,self.i["id"]))
        records=self.store.list(investigation_id=restored["id"])
        new_a=next(r for r in records if r["kind"]=="artifact")
        claim=next(r for r in records if r["kind"]=="claim")
        self.assertNotEqual(a["id"],new_a["id"])
        self.assertEqual(a["sha256"],new_a["sha256"])
        self.assertEqual(claim["artifact_id"],new_a["id"])
        self.assertFalse(next(r for r in records if r["kind"]=="watch")["enabled"])
        self.assertTrue(next(r for r in records if r["kind"]=="import_history")["events"])

    def test_corrupt_archive_does_not_import(self):
        a=self.source();raw=archive(self.store,self.i["id"]);damaged=io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(raw)) as old,zipfile.ZipFile(damaged,"w") as new:
            for item in old.namelist():
                new.writestr(item,b"tampered" if item.startswith("originals/") else old.read(item))
        with self.assertRaisesRegex(ValueError,"integrity"):
            restore(self.store,damaged.getvalue())
        self.assertEqual(1,len(self.store.list("investigation")))

    def test_dossier_keeps_assertions_separate_from_verification(self):
        a=self.source();content=dossier(self.store,self.i["id"])
        self.assertIn("source-documented",content)
        self.assertIn(a["sha256"],content)
        self.assertIn("not independent verification",content)

    def test_recursive_research_honors_budget_and_depth(self):
        engine=self.runtime()
        op=engine.start(self.i["id"],"research","Trace original records",urls=[self.base+"/source"],budget=2,depth=1)
        done=self.wait_operation(op["id"])
        self.assertEqual(done["status"],"complete")
        self.assertEqual(done["usage"]["requests"],2)
        self.assertEqual(FixtureHandler.requests,["/source","/second"])
        self.assertEqual(2,len([o for o in self.store.list("operation") if o.get("parent_id")==op["id"]]))

    def test_depth_zero_stops_at_original_source(self):
        engine=self.runtime()
        op=engine.start(self.i["id"],"research","Trace original",urls=[self.base+"/source"],budget=5,depth=0)
        self.wait_operation(op["id"])
        self.assertEqual(["/source"],FixtureHandler.requests)

    def test_search_leads_are_retrieved_before_becoming_artifacts(self):
        self.store.save_settings({"search_url":self.base+"/search"})
        engine=self.runtime()
        op=engine.start(self.i["id"],"research","signal",budget=2,depth=0)
        done=self.wait_operation(op["id"])
        self.assertEqual("complete",done["status"])
        self.assertEqual(1,len(self.store.list("artifact")))
        self.assertEqual(2,len(FixtureHandler.requests))

    def test_failed_source_retrieval_is_retained(self):
        engine=self.runtime()
        op=engine.start(self.i["id"],"ingest","Import two sources",urls=[self.base+"/missing",self.base+"/source"])
        done=self.wait_operation(op["id"])
        self.assertEqual("partial",done["status"])
        self.assertTrue(any("error" in result for result in done["output"]))
        self.assertEqual(1,len(self.store.list("artifact")))

    def test_pause_and_resume_does_not_repeat_completed_source(self):
        engine=self.runtime()
        op=engine.start(self.i["id"],"ingest","Pause test",urls=[self.base+"/slow",self.base+"/second"])
        self.assertTrue(FixtureHandler.slow_started.wait(3))
        engine.control(op["id"],"pause");FixtureHandler.slow_release.set()
        paused=self.wait_operation(op["id"])
        self.assertEqual("paused",paused["status"])
        self.assertEqual([self.base+"/slow"],paused["checkpoint"]["done"])
        engine.control(op["id"],"resume")
        self.assertEqual("complete",self.wait_operation(op["id"])["status"])
        self.assertEqual(["/slow","/second"],FixtureHandler.requests)

    def test_restart_marks_incomplete_work_paused(self):
        op=self.store.create("operation",self.i["id"],title="Interrupted",status="running",mode="research",checkpoint={"used":1})
        self.runtime()
        self.assertEqual("paused",self.store.get(op["id"])["status"])
        self.assertEqual(1,self.store.get(op["id"])["checkpoint"]["used"])

    def test_monitor_detects_changes_reversions_and_stable_content(self):
        engine=self.runtime()
        watch=self.store.create("watch",self.i["id"],title="Watch",urls=[self.base+"/source"],enabled=False,interval_minutes=60,next_run=now())
        changes=[]
        for text in ["Version A source text for the monitoring test.","Version B source text for the monitoring test.","Version A source text for the monitoring test.","Version A source text for the monitoring test."]:
            FixtureHandler.content=text
            op=engine.start(self.i["id"],"monitor","Watch source",watch_id=watch["id"])
            changes.append(self.wait_operation(op["id"])["output"][0]["change"])
        self.assertEqual(["baseline","changed","changed","unchanged"],changes)
        self.assertEqual(2,len(self.store.list("artifact")))

    def test_all_six_provider_protocols_and_model_discovery(self):
        for kind in ("anthropic","openai","openrouter","venice","ollama","lmstudio"):
            with self.subTest(provider=kind):
                settings={**self.store.settings(),"provider":kind,"base_url":self.base,"model":"fixture-model","_api_key":"test-only-token"}
                provider=Provider(settings)
                self.assertEqual(["fixture-model"],provider.models())
                result=provider.chat("Return JSON.","Fixture investigation")
                self.assertIn("support",result["output"])
                self.assertEqual(kind,result["provider"])
                call=FixtureHandler.calls[-1]
                if kind=="anthropic":
                    self.assertEqual("/messages",call["path"])
                    self.assertIn("system",call["body"])
                    self.assertIn("x-api-key",{k.lower():v for k,v in call["headers"].items()})
                elif kind=="openai":
                    self.assertEqual("/responses",call["path"])
                    self.assertFalse(call["body"]["store"])
                elif kind=="ollama":
                    self.assertEqual("/api/chat",call["path"])
                else:
                    self.assertEqual("/chat/completions",call["path"])

    def test_profiles_persist_independent_model_choices(self):
        self.store.save_settings({"provider":"ollama","base_url":self.base,"model":"local-model","max_output_tokens":2048})
        self.store.save_settings({"provider":"anthropic","base_url":self.base,"model":"cloud-model"})
        profiles=self.store.settings()["profiles"]
        self.assertEqual("local-model",profiles["ollama"]["model"])
        self.assertEqual("cloud-model",profiles["anthropic"]["model"])
        self.assertEqual("local-model",self.store.runtime_settings("ollama")["model"])

    def test_models_fetch_every_page_and_sort_without_truncation(self):
        pages=[{"data":[{"id":"Model-10"},{"id":"alpha-2"}],"has_more":True,"last_id":"alpha-2"},
               {"data":[{"id":"model-2"},{"id":"alpha-2"}]+[{"id":f"z-model-{n}"} for n in range(160,0,-1)],"has_more":False}]
        provider=Provider({**self.store.settings(),"provider":"anthropic","base_url":self.base})
        with patch("rabbit.providers.request_json",side_effect=pages) as request:
            models=provider.models()
        self.assertEqual(163,len(models))
        self.assertEqual(["alpha-2","model-2","Model-10","z-model-1","z-model-2"],models[:5])
        self.assertEqual("z-model-160",models[-1])
        self.assertEqual(self.base+"/models?after_id=alpha-2",request.call_args_list[1].args[0])

    def test_models_fetch_all_provider_catalogs(self):
        for provider,path in [("venice","/models?type=all"),("ollama","/api/tags"),("lmstudio","/models"),("openai","/models"),("compatible","/models")]:
            with self.subTest(provider=provider),patch("rabbit.providers.request_json",return_value={"data":[{"id":"z-10"},{"id":"A-2"}],"models":[{"name":"z-10"},{"name":"A-2"}]}) as request:
                self.assertEqual(["A-2","z-10"],Provider({**self.store.settings(),"provider":provider,"base_url":self.base}).models())
                self.assertEqual(self.base+path,request.call_args.args[0])
        with patch("rabbit.providers.request_json",side_effect=[{"data":[{"id":"z-chat"}]},{"data":[{"id":"a-embed"},{"id":"z-chat"}]}]) as request:
            self.assertEqual(["a-embed","z-chat"],Provider({**self.store.settings(),"provider":"openrouter","base_url":self.base}).models())
            self.assertEqual(self.base+"/embeddings/models",request.call_args.args[0])

    def test_models_do_not_report_partial_catalog_as_complete(self):
        provider=Provider({**self.store.settings(),"provider":"anthropic","base_url":self.base})
        with patch("rabbit.providers.request_json",return_value={"data":[{"id":"one"}],"has_more":True,"last_id":"one"}):
            with self.assertRaisesRegex(ValueError,"complete list"):
                provider.models()
        with patch("rabbit.providers.request_json",side_effect=[{"data":[{"id":"one"}],"has_more":True,"last_id":"one"},ValueError("second page unavailable")]):
            with self.assertRaisesRegex(ValueError,"second page unavailable"):
                provider.models()

    @unittest.skipUnless(os.name=="nt","Windows credential protection")
    def test_models_save_key_fetch_and_reuse_without_changing_active_model(self):
        application=Application(self.temp.name,example=False);self.engine=application.engine
        application.store.save_settings({"provider":"ollama","base_url":self.base,"model":"keep-active"})
        with patch("rabbit.providers.request_json",return_value={"data":[{"id":"model-2"}]}) as request:
            result=application.post("/api/models",{"provider":"anthropic","base_url":self.base,"api_key":"test-catalog-key","save_connection":True})
            self.assertEqual("test-catalog-key",request.call_args.kwargs["headers"]["x-api-key"])
        self.assertTrue(result["connection_saved"])
        self.assertEqual("keep-active",application.store.settings()["model"])
        self.assertEqual("ollama",application.store.settings()["provider"])
        self.assertNotIn("test-catalog-key",json.dumps(result))
        self.assertEqual(["model-2"],Store(self.temp.name).settings()["model_catalogs"]["anthropic"]["models"])
        with patch("rabbit.providers.request_json",side_effect=ValueError("server unavailable")) as request:
            failed=application.post("/api/models",{"provider":"anthropic","base_url":self.base,"api_key":"","save_connection":True})
            self.assertEqual("test-catalog-key",request.call_args.kwargs["headers"]["x-api-key"])
        self.assertTrue(failed["connection_saved"])
        self.assertIn("server unavailable",failed["error"])
        self.assertEqual(["model-2"],application.store.settings()["model_catalogs"]["anthropic"]["models"])

    @unittest.skipUnless(os.name=="nt","Windows credential protection")
    def test_credentials_are_encrypted_and_excluded_from_export(self):
        self.source()
        self.store.save_settings({"provider":"anthropic","api_key":"test-only-not-a-real-secret"})
        self.assertTrue(self.store.credentials.has("anthropic"))
        self.assertEqual("test-only-not-a-real-secret",self.store.runtime_settings()["_api_key"])
        self.assertNotIn("test-only-not-a-real-secret",self.store.credentials.path.read_text())
        self.assertNotIn("test-only-not-a-real-secret",json.dumps(self.store.settings()))
        with zipfile.ZipFile(io.BytesIO(archive(self.store,self.i["id"]))) as z:
            self.assertFalse(any("credential" in name for name in z.namelist()))

    def test_tribunal_reviews_are_independent_and_ledgered(self):
        self.source()
        self.store.save_settings({"provider":"lmstudio","base_url":self.base,"model":"fixture-model"})
        engine=self.runtime()
        op=engine.start(self.i["id"],"tribunal","Test a possible instrumental cause",budget=6)
        done=self.wait_operation(op["id"])
        self.assertEqual("complete",done["status"])
        self.assertEqual(5,len(done["output"]))
        self.assertEqual(6,len(FixtureHandler.calls))
        first_contexts=[c["body"]["messages"][1]["content"] for c in FixtureHandler.calls[:5]]
        self.assertEqual(1,len(set(first_contexts)))
        self.assertNotIn('"reviews"',first_contexts[0])
        self.assertIn('"reviews"',FixtureHandler.calls[-1]["body"]["messages"][1]["content"])
        self.assertEqual("source-documented",self.store.list("claim")[0]["status"])

    def test_semantic_search_uses_chosen_embedding_connection(self):
        a=self.source("The signal was recorded by Northstar Observatory during a controlled survey.")
        b=self.source("The receiver was calibrated by a maintenance team before deployment.")
        self.store.save_settings({"provider":"ollama","base_url":self.base,"model":"fixture-model","embedding_model":"fixture-embed"})
        results=semantic_search(self.store,"signal")
        self.assertEqual(a["id"],results[0]["id"])
        self.assertEqual("semantic similarity",results[0]["match_type"])
        count=len(FixtureHandler.calls);semantic_search(self.store,"signal")
        self.assertEqual(count+1,len(FixtureHandler.calls))

    def test_conflict_candidates_need_the_same_sentence_and_a_differing_number(self):
        ingest=lambda name,text:self.intake.ingest(self.i["id"],text.encode(),name,"text/plain")
        ingest("log.txt","The observatory recorded the narrow-band signal for 72 seconds on 1977-08-15.\nRevenue in 2019 was 5 million dollars for the whole group.\nThe RX-7 receiver was calibrated before the survey began that night.")
        ingest("reprint.txt","The observatory recorded the narrow-band signal for 37 seconds on 1977-08-15.\nRevenue in 2020 was 6 million dollars for the whole group.\nThe RX-9 receiver was calibrated before the survey began that night.")
        found=find_conflicts(self.store.list(investigation_id=self.i["id"]))
        self.assertEqual(1,len(found))  # the series (every number differs) and the model names (RX-7 / RX-9) are not conflicts
        self.assertEqual({"72","37"},{found[0]["differences"][0]["a"],found[0]["differences"][0]["b"]})
        self.assertEqual(1,found[0]["shared_numbers"])
        self.assertEqual(2,len(set(found[0]["artifacts"])))
        self.assertIn("## Possible conflicts between sources",dossier(self.store,self.i["id"]))
        application=Application(self.temp.name,example=False);self.engine=application.engine
        self.assertEqual(found,application.state(self.i["id"])["conflicts"])

    def test_one_source_repeating_a_sentence_is_not_a_conflict(self):
        self.source("The tower is 300 meters tall according to the first survey team.\nThe tower is 324 meters tall according to the first survey team.")
        self.assertEqual([],find_conflicts(self.store.list(investigation_id=self.i["id"])))
        self.assertNotIn("Possible conflicts",dossier(self.store,self.i["id"]))

    def test_summaries_count_records_and_archived_investigations_stop_watching(self):
        self.source()
        summary=self.store.summaries()[self.i["id"]]
        self.assertEqual(1,summary["counts"]["artifact"])
        self.assertGreaterEqual(summary["last_activity"],self.i["created_at"])
        engine=self.runtime()
        watch=self.store.create("watch",self.i["id"],title="Watch",urls=[self.base+"/source"],enabled=True,interval_minutes=60,next_run="",last_run=None)
        self.assertTrue(engine.watch_due(watch))
        application=Application(self.temp.name,example=False)
        application.engine.shutdown.set()
        application.post("/api/records/"+self.i["id"],{"status":"archived"})
        self.assertFalse(engine.watch_due(watch))
        self.assertFalse(engine.watch_due({**watch,"enabled":False}))

    def test_page_text_leaves_out_site_menus_but_keeps_the_article_header(self):
        page=b"""<html><head><title>Signal report</title></head><body>
          <header><a href="/login">Sign In Here</a> Main Menu Portal</header>
          <nav><a href="/random">Random Article Link</a></nav>
          <div role="navigation">Toggle Sidebar Panel</div>
          <main><article><header><h1>Northstar Observatory Signal Report</h1></header>
            <p>Mara Voss recorded the signal. Mara Voss logged it twice. See <a href="https://example.org/log">the log</a>.</p>
            <footer>Filed by the Perseid Survey desk.</footer></article></main>
          <footer>About This Website <a href="/terms">Terms</a></footer></body></html>"""
        text,_,details=extract(page,"report.html","text/html")
        for kept in ("Northstar Observatory Signal Report","Mara Voss recorded the signal","Filed by the Perseid Survey desk"):
            self.assertIn(kept,text)
        for left_out in ("Sign In Here","Main Menu Portal","Random Article Link","Toggle Sidebar Panel","About This Website"):
            self.assertNotIn(left_out,text)
        self.assertEqual(["https://example.org/log"],details["links"])
        self.assertIn("without site menus",details["method"])
        self.assertEqual("html",extract(b"<p>Plain page with no menus at all, only this sentence.</p>","plain.html","text/html")[2]["method"])
        artifact=self.intake.ingest(self.i["id"],page,"report.html","text/html")
        self.assertEqual(page,(self.store.blobs/artifact["sha256"]).read_bytes())
        mentions={self.store.get(r["target"])["name"]:r["occurrences"] for r in self.store.list("relationship",self.i["id"]) if r["relation"]=="mentions"}
        self.assertEqual(2,mentions["Mara Voss"])
        self.assertEqual(1,mentions["Perseid Survey"])
        self.assertNotIn("Main Menu Portal",mentions)

    def test_a_decimal_point_does_not_end_a_sentence(self):
        self.source("Acme Holdings reported revenue of $4.2 million for the fiscal year ended 2021, according to the annual filing. Net margin rose to 12.5% in the period, the filing says.")
        self.assertEqual(["Acme Holdings reported revenue of $4.2 million for the fiscal year ended 2021, according to the annual filing.",
                          "Net margin rose to 12.5% in the period, the filing says."],sorted(c["statement"] for c in self.store.list("claim")))
        started=time.monotonic()
        self.source("word "*40000+".x and a tail that makes this one very long line of text")
        self.assertLess(time.monotonic()-started,5)

    def test_small_extraction_details(self):
        text,_,details=extract(b'<title>Acme quarterly results</title><svg><title>Menu</title></svg><p>The filing is at https://example.org/report.pdf. Also see https://example.org/a, which mirrors it.</p>',"page.html","text/html")
        self.assertEqual("Acme quarterly results",details["title"])
        self.assertEqual(["https://example.org/report.pdf","https://example.org/a"],details["links"])
        buf=io.BytesIO()
        with zipfile.ZipFile(buf,"w") as z:
            z.writestr("xl/worksheets/sheet1.xml",'<worksheet xmlns="urn:test"><sheetData><row><c><f>SUM(A1:B1)</f><v>350</v></c><c t="inlineStr"><is><t>Total revenue</t></is></c></row></sheetData></worksheet>')
        self.assertEqual("350\tTotal revenue",extract(buf.getvalue(),"book.xlsx","application/octet-stream")[0])
        banner=extract(b"<header><h1>Council votes on the harbour plan</h1><a href='/'>Home Page Link</a></header><p>The vote was held on Tuesday evening in the main hall.</p>","news.html","text/html")[0]
        self.assertIn("Council votes on the harbour plan",banner)
        self.assertNotIn("Home Page Link",banner)
        plain=self.source("Plain text that already is its own extraction, long enough to be a claim.")
        with self.assertRaisesRegex(ValueError,"nothing new"):
            self.intake.reextract(plain["id"])
        self.assertFalse([r for r in self.store.list("relationship") if r["relation"]=="extracted_from"])
        self.assertEqual("application/octet-stream",self.intake.ingest(self.i["id"],b"\x00\x01binary","blob.bin","text/html\r\nX-Injected: 1")["mime"])

    def test_a_minus_sign_makes_a_different_number(self):
        ingest=lambda name,text:self.intake.ingest(self.i["id"],text.encode(),name,"text/plain")
        ingest("report.txt","The group reported an operating balance of -100 million dollars.\nThe RX-7 receiver was calibrated before the survey began that night.")
        ingest("summary.txt","The group reported an operating balance of 100 million dollars.\nThe RX-9 receiver was calibrated before the survey began that night.")
        found=find_conflicts(self.store.list(investigation_id=self.i["id"]))
        self.assertEqual(1,len(found))
        self.assertEqual({"-100","100"},{found[0]["differences"][0]["a"],found[0]["differences"][0]["b"]})

    def test_last_activity_follows_a_rename_as_well_as_new_records(self):
        self.source()
        before=self.store.summaries()[self.i["id"]]["last_activity"]
        time.sleep(.01)
        renamed=self.store.update(self.i["id"],title="Renamed inquiry")
        after=self.store.summaries()[self.i["id"]]
        self.assertEqual(renamed["updated_at"],after["last_activity"])
        self.assertGreater(after["last_activity"],before)
        empty=self.store.create("investigation",title="Nothing in it yet")
        self.assertEqual({"counts":{},"last_activity":empty["updated_at"]},self.store.summaries()[empty["id"]])

    def test_repeated_template_lines_are_not_conflicts(self):
        for name in ("a.txt","b.txt","c.txt"):
            lines=[f"Acme Holdings plc Annual Report and Accounts 2021 for members, page {n} of 40." for n in (12,13)]
            self.intake.ingest(self.i["id"],("\n".join(lines)+f"\nIssued by the {name} desk for the members.").encode(),name,"text/plain")
        self.assertEqual([],find_conflicts(self.store.list(investigation_id=self.i["id"])))

    def test_the_change_number_moves_with_every_change(self):
        before=self.store.pulse(self.i["id"])
        note=self.store.create("note",self.i["id"],title="Note",body="First")
        after=self.store.pulse(self.i["id"])
        self.assertGreater(after,before)
        self.store.update(note["id"],body="Second")
        self.assertGreater(self.store.pulse(self.i["id"]),after)

    def test_concurrent_updates_do_not_overwrite_each_other(self):
        note=self.store.create("note",self.i["id"],title="Note",body="",left=0,right=0)
        def bump(field):
            for value in range(1,151):
                self.store.update(note["id"],**{field:value})
        threads=[threading.Thread(target=bump,args=(field,)) for field in ("left","right")]
        for thread in threads:thread.start()
        for thread in threads:thread.join()
        final=self.store.get(note["id"])
        self.assertEqual((150,150),(final["left"],final["right"]))

    def test_a_check_interrupted_by_a_restart_does_not_hold_its_watch_back(self):
        watch=self.store.create("watch",self.i["id"],title="Watch",urls=[self.base+"/source"],enabled=True,interval_minutes=60,next_run="9999",last_run=None)
        stuck=self.store.create("operation",self.i["id"],title="Watch",objective="Watch",mode="monitor",status="running",options={"watch_id":watch["id"]},checkpoint={},output=[])
        research=self.store.create("operation",self.i["id"],title="Question",objective="Question",mode="research",status="running",options={},checkpoint={},output=[])
        watch=self.store.update(watch["id"],last_operation=stuck["id"])
        engine=self.runtime()
        self.assertEqual("cancelled",self.store.get(stuck["id"])["status"])
        self.assertEqual("paused",self.store.get(research["id"])["status"])
        self.assertTrue(engine.watch_due({**watch,"next_run":""}))
        self.assertFalse(engine.watch_due({**watch,"next_run":"","last_operation":self.store.create("operation",self.i["id"],title="W",mode="monitor",status="running")["id"]}))

    def test_tribunal_refunds_a_failed_call_and_can_be_resumed(self):
        self.source()
        self.store.save_settings({"provider":"lmstudio","base_url":self.base,"model":"fixture-model"})
        engine=self.runtime()
        real,failed=Provider.chat,[]
        def flaky(provider,system,user):
            if "Compare these independent reviews" in system and not failed:
                failed.append(1)
                raise ValueError("Request failed (HTTP 429: Too Many Requests).")
            return real(provider,system,user)
        with patch.object(Provider,"chat",flaky):
            op=engine.start(self.i["id"],"tribunal","Test a possible instrumental cause",budget=6)
            first=self.wait_operation(op["id"])
            self.assertEqual("partial",first["status"])
            self.assertEqual(5,len(first["output"]))
            engine.control(op["id"],"resume")
            done=self.wait_operation(op["id"])
        self.assertEqual("complete",done["status"])
        self.assertEqual(7,done["usage"]["requests"])
        self.assertEqual(6,len(FixtureHandler.calls))

    def test_research_keeps_its_last_step_for_the_model(self):
        self.store.save_settings({"provider":"lmstudio","base_url":self.base,"model":"fixture-model"})
        engine=self.runtime()
        op=engine.start(self.i["id"],"research","Follow the source",budget=2,depth=0,urls=[self.base+"/one",self.base+"/two",self.base+"/three"])
        done=self.wait_operation(op["id"])
        self.assertEqual(1,len(self.store.list("artifact")))
        self.assertEqual(1,len(FixtureHandler.calls))
        self.assertTrue(done.get("analysis"))
        self.assertEqual(2,done["usage"]["requests"])

    @unittest.skipUnless(os.name=="nt","Windows credential protection")
    def test_a_saved_key_is_sent_only_to_the_address_it_was_saved_for(self):
        application=Application(self.temp.name,example=False);self.engine=application.engine
        with patch("rabbit.providers.request_json",return_value={"data":[{"id":"m"}]}):
            application.post("/api/models",{"provider":"openai","base_url":self.base,"api_key":"test-only-key","save_connection":True})
        with patch("rabbit.providers.request_json",return_value={"data":[]}) as request:
            with self.assertRaisesRegex(ValueError,"saved key belongs to"):
                application.post("/api/models",{"provider":"openai","base_url":"http://elsewhere.example/v1"})
            with self.assertRaisesRegex(ValueError,"ends in KEY or TOKEN"):
                application.post("/api/models",{"provider":"lmstudio","base_url":self.base,"key_env":"PATH"})
            request.assert_not_called()
        self.assertEqual("",application.store.credentials.get("openai","http://elsewhere.example/v1"))
        self.assertEqual("test-only-key",application.store.credentials.get("openai",self.base+"/"))
        self.assertEqual({"openai":self.base},application.credential_state()["credential_addresses"])
        older=json.loads(application.store.credentials.path.read_text());older["openai"]=older["openai"]["secret"]
        application.store.credentials.path.write_text(json.dumps(older))
        self.assertEqual(self.base,Store(self.temp.name).credentials.address("openai"))

    def test_model_context_draws_on_every_source(self):
        self.store.save_settings({"provider":"none","context_chars":1000})
        self.intake.ingest(self.i["id"],("Long source sentence number one goes on. "*200).encode(),"long.txt","text/plain")
        self.intake.ingest(self.i["id"],b"A short second source that would have been left out before this change.","short.txt","text/plain")
        context=self.runtime().context(self.i["id"])
        by_title={a["title"]:a for a in context["artifacts"]}
        self.assertEqual({"long.txt","short.txt"},set(by_title))
        self.assertEqual(0,context["omitted_artifacts"])
        self.assertFalse(by_title["short.txt"]["excerpt_truncated"])
        self.assertTrue(by_title["long.txt"]["excerpt_truncated"])
        self.assertLessEqual(sum(len(a["text"]) for a in context["artifacts"]),1000)

    def test_a_blocked_run_looks_again_when_resumed(self):
        engine=self.runtime()
        op=engine.start(self.i["id"],"research","A question with nothing to go on yet")
        self.assertEqual("blocked",self.wait_operation(op["id"])["status"])
        self.source(f"The first lead is published at {self.base}/lead and it is worth reading in full.")
        engine.control(op["id"],"resume")
        self.assertIn(self.wait_operation(op["id"])["status"],{"complete","partial"})
        self.assertGreaterEqual(len(self.store.list("artifact")),2)

    def test_a_pasted_passage_is_text_whatever_its_title(self):
        application=Application(self.temp.name,example=False);self.engine=application.engine
        pasted=application.post("/api/ingest",{"investigation_id":self.i["id"],"name":"Quarterly report.pdf","mime":"text/plain","text":"A passage pasted under a title that ends like a document name, kept as text."})
        self.assertEqual("Quarterly report.pdf.txt",pasted["filename"])
        self.assertIn("pasted under a title",pasted["text"])

    def test_a_refused_request_carries_the_providers_reason(self):
        provider=Provider({"provider":"compatible","base_url":self.base+"/refuse","model":"m","key_env":"","_api_key":"k"})
        with self.assertRaisesRegex(ValueError,r"answered HTTP 429: You have no credits remaining\."):
            provider.chat("system","content")

    def test_a_reply_that_spent_its_budget_thinking_says_so(self):
        replies={"anthropic":{"content":[{"type":"thinking","thinking":""}],"stop_reason":"max_tokens","usage":{}},
                 "openai":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"reasoning","summary":[]}],"usage":{}},
                 "openrouter":{"choices":[{"finish_reason":"length","message":{"content":"","reasoning":"long"}}],"usage":{}}}
        for kind,reply in replies.items():
            provider=Provider({"provider":kind,"base_url":self.base,"model":"m","key_env":"","_api_key":"k","max_output_tokens":300})
            with patch("rabbit.providers.request_json",return_value=reply):
                with self.assertRaisesRegex(ValueError,r"whole output budget \(300 tokens\)",msg=kind):
                    provider.chat("system","content")

    def test_openrouter_lists_what_the_key_can_use_and_venice_gets_no_added_system_prompt(self):
        seen=[]
        def answer(url,payload=None,headers=None,timeout=120):
            seen.append((url,payload))
            return {"data":[{"id":"a/b"}]} if payload is None else {"choices":[{"message":{"content":"{}"},"finish_reason":"stop"}],"usage":{}}
        base="https://router.example/api/v1"
        with patch("rabbit.providers.request_json",side_effect=answer):
            Provider({"provider":"openrouter","base_url":base,"model":"","key_env":"","_api_key":"k"}).models()
            Provider({"provider":"openrouter","base_url":base,"model":"","key_env":"","_api_key":""}).models()
            Provider({"provider":"venice","base_url":base,"model":"m","key_env":"","_api_key":"k"}).chat("system","content")
        self.assertEqual([base+"/models/user",base+"/embeddings/models",base+"/models",base+"/embeddings/models"],[url for url,_ in seen[:4]])
        self.assertEqual({"include_venice_system_prompt":False},seen[-1][1]["venice_parameters"])

    def test_only_this_computers_own_names_are_served(self):
        application=Application(self.temp.name,example=False);self.engine=application.engine
        server=WorkbenchServer(0,make_handler(application),allowed_hosts=["Bench.Example"])
        threading.Thread(target=server.serve_forever,daemon=True).start()
        port=server.server_port
        def status(host,post=False):
            request=urllib.request.Request(f"http://127.0.0.1:{port}/api/"+("investigations" if post else "health"),headers={"Host":host,"Content-Type":"application/json"},data=json.dumps({"title":"From another name"}).encode() if post else None)
            try:
                return urllib.request.urlopen(request).status
            except urllib.error.HTTPError as error:
                return error.code
        try:
            for host in (f"127.0.0.1:{port}",f"localhost:{port}","localhost",f"bench.example:{port}"):
                self.assertEqual(200,status(host),host)
            for host in (f"rebind.example:{port}","10.9.0.7",""):
                self.assertEqual(403,status(host),host)
            self.assertEqual(403,status(f"rebind.example:{port}",post=True))
            self.assertEqual(1,len(self.store.list("investigation")))
            server.lan=ipaddress.ip_network("10.9.0.0/24")
            self.assertEqual(200,status(f"10.9.0.7:{port}"))
            self.assertEqual(403,status(f"10.8.0.7:{port}"))
        finally:
            server.shutdown();server.server_close()

    def test_local_http_api_roundtrip_and_immutable_artifacts(self):
        application=Application(self.temp.name,example=False)
        self.engine=application.engine
        server=ThreadingHTTPServer(("127.0.0.1",0),make_handler(application))
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        base=f"http://127.0.0.1:{server.server_port}"
        try:
            request=urllib.request.Request(base+"/api/ingest",data=json.dumps({"investigation_id":self.i["id"],"text":FixtureHandler.content,"name":"api.txt"}).encode(),headers={"Content-Type":"application/json"})
            a=json.load(urllib.request.urlopen(request))
            state=json.load(urllib.request.urlopen(base+"/api/investigations/"+self.i["id"]))
            self.assertTrue(any(r["kind"]=="claim" for r in state["records"]))
            self.assertEqual(FixtureHandler.content.encode(),urllib.request.urlopen(base+"/api/original/"+a["id"]).read())
            with self.assertRaisesRegex(ValueError,"immutable"):
                application.post("/api/records/"+a["id"],{"text":"overwrite"})
            bootstrap=json.load(urllib.request.urlopen(base+"/api/bootstrap"))
            self.assertTrue(set(("anthropic","openai","openrouter","venice","ollama","lmstudio")).issubset(bootstrap["providers"]))
            self.assertEqual(1,bootstrap["summaries"][self.i["id"]]["counts"]["artifact"])
        finally:
            server.shutdown();server.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
