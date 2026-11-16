"""Captures the README screenshots, hero and timelapse from a real run of the Windows workbench.

It starts the app on a spare port with an empty data directory, drives it in the installed
Chrome the way a person would, and writes the images next to this file. Nothing is mocked:
the two web pages are retrieved live while the recording runs. The "sources disagree" shot
uses two short passages that this script pastes in, and the README caption says so.

Needs Playwright for Python (it uses the installed Chrome), Pillow, ffmpeg on PATH and
network access. Run from the repository root:

    python -X utf8 docs/readme/capture.py
    python -X utf8 docs/readme/capture.py rabbit    # only rabbit.gif, the guide's recording; no network needed
"""
import base64
import json
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
APP = ROOT / "windows-workbench"
RUN = APP / "work" / "readme-run"
PORT = 4794
BASE = f"http://127.0.0.1:{PORT}"
QUESTION = "What was the Wow! signal, and has anyone explained it?"
PAGES = ["https://en.wikipedia.org/wiki/Wow!_signal", "https://en.wikipedia.org/wiki/Big_Ear"]
DEMO = [("Observatory log, original.txt",
         "The Northstar Observatory recorded the narrow-band signal for 72 seconds on 1977-08-15.\n"
         "The receiver was pointed at declination minus 27 degrees for the whole survey that night.\n"
         "Mara Voss signed the observing log at 23:16 local time after the run ended."),
        ("Newsletter reprint.txt",
         "The Northstar Observatory recorded the narrow-band signal for 37 seconds on 1977-08-15.\n"
         "The receiver was pointed at declination minus 27 degrees for the whole survey that night.\n"
         "Mara Voss signed the observing log at 23:41 local time after the run ended.")]


def post(path, body):
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(request))


def start_server(example=False):
    shutil.rmtree(RUN, ignore_errors=True)
    (RUN / "video").mkdir(parents=True)
    (RUN / "rabbit").mkdir()
    server = subprocess.Popen([sys.executable, "-X", "utf8", str(APP / "app.py"), "--port", str(PORT),
                               "--data-dir", str(RUN / "data")] + ([] if example else ["--no-example"]), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            urllib.request.urlopen(BASE + "/api/health")
            return server
        except OSError:
            time.sleep(.2)
    server.kill()
    raise RuntimeError("The workbench did not start.")


# The rabbit guide offers a walkthrough on a first visit. These pictures show the screens, so it has been met.
MET_THE_RABBIT = "try { localStorage.setItem('rh-guide-met', '1') } catch (e) {}"


def record_run(browser):
    """The recorded flow: a question, two real pages, the claims, the graph, the dates."""
    context = browser.new_context(viewport={"width": 1280, "height": 800})
    context.add_init_script(MET_THE_RABBIT)
    page = context.new_page()
    pause = page.wait_for_timeout
    # Chrome's own screencast: a frame each time the page repaints, with its timestamp.
    frames, cdp = [], context.new_cdp_session(page)

    def keep(frame):
        path = RUN / "video" / f"{len(frames):05d}.jpg"
        path.write_bytes(base64.b64decode(frame["data"]))
        frames.append((frame["metadata"]["timestamp"], path))
        cdp.send("Page.screencastFrameAck", {"sessionId": frame["sessionId"]})

    cdp.on("Page.screencastFrame", keep)
    cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 82, "maxWidth": 1280, "maxHeight": 800})
    page.goto(BASE)
    page.wait_for_selector("#starting-point")
    pause(1200)
    page.locator("#starting-point").press_sequentially(QUESTION, delay=40)
    pause(500)
    page.click("#start-form button[type=submit]")
    page.wait_for_selector(".overview-main")
    pause(1500)
    page.click(".overview-actions [data-action=drop]")
    page.wait_for_selector("#drop-zone")
    pause(900)
    page.click("[data-action=urls]")
    page.locator("textarea[name=urls]").press_sequentially("\n".join(PAGES), delay=10)
    pause(600)
    page.click("#modal-form button[type=submit]")
    page.wait_for_selector(".operation")
    page.wait_for_function("['complete','partial','failed','blocked'].includes(document.querySelector('.operation .badge')?.textContent.trim())", timeout=120000)
    pause(1800)
    page.click(".case-nav [data-nav=sources]")
    page.wait_for_selector("#claim-search")
    pause(1200)
    page.locator("#claim-search").scroll_into_view_if_needed()
    page.locator("#claim-search").press_sequentially("1977", delay=120)
    pause(1800)
    page.click(".case-nav [data-nav=weave]")
    page.wait_for_selector(".graph-node")
    page.evaluate("window.scrollTo(0, 0)")
    pause(1500)
    named_node(page).click()
    page.wait_for_selector(".workbench.has-selection")
    pause(2200)
    page.click("[data-view=timeline]")
    page.wait_for_selector(".timeline")
    pause(1600)
    page.click(".case-nav [data-nav=overview]")
    pause(2200)
    investigation = page.url.split("#/")[1].split("/")[0]
    cdp.send("Page.stopScreencast")
    frames.append((time.time(), frames[-1][1]))
    context.close()
    return investigation, frames


def rabbit(browser):
    """The guide on a first visit: he hops out of the logo, shows two places, signs off and goes home.

    The window is tall enough that the page never has to scroll, so the logo he leaves and returns to stays in view.
    """
    context = browser.new_context(viewport={"width": 960, "height": 760})
    page = context.new_page()
    pause = page.wait_for_timeout
    frames, cdp = [], context.new_cdp_session(page)

    def keep(frame):
        path = RUN / "rabbit" / f"{len(frames):05d}.jpg"
        path.write_bytes(base64.b64decode(frame["data"]))
        frames.append((frame["metadata"]["timestamp"], path))
        cdp.send("Page.screencastFrameAck", {"sessionId": frame["sessionId"]})

    def said(then):
        page.wait_for_selector("#guide .guide-card.open")
        pause(then)

    cdp.on("Page.screencastFrame", keep)
    page.goto(BASE)
    page.wait_for_selector("#starting-point")
    cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 960, "maxHeight": 760})
    said(1700)                                  # he has hopped out and offered the walkthrough
    page.click("#guide [data-guide=tour]")
    said(2300)
    page.click("#guide [data-guide=next]")
    said(2300)
    page.click("#guide [data-guide=skip]")
    said(2300)
    page.click("#guide [data-guide=home]")
    page.wait_for_selector("#guide .guide-unit", state="hidden")
    pause(1000)
    if page.evaluate("scrollY"):
        raise RuntimeError("The page scrolled during the rabbit's recording; make the window taller.")
    cdp.send("Page.stopScreencast")
    frames.append((time.time(), frames[-1][1]))
    context.close()
    return frames


def save(image_bytes_path, name, quality=86):
    Image.open(image_bytes_path).convert("RGB").save(HERE / name, "WEBP", quality=quality, method=6)
    Path(image_bytes_path).unlink()
    print("wrote", name)


def stills(browser, investigation, demo):
    context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
    context.add_init_script(MET_THE_RABBIT)
    page = context.new_page()
    temp = RUN / "still.png"

    def shot(name, route, prepare=None, element=None):
        page.goto(f"{BASE}/#/{route}" if route else BASE + "/#/")
        page.wait_for_timeout(900)
        page.evaluate("window.scrollTo(0, 0)")
        if prepare:
            prepare()
            page.wait_for_timeout(700)
        (page.locator(element) if element else page).screenshot(path=str(temp))
        save(temp, name)

    page.goto(BASE)
    page.wait_for_selector(".investigation-row")
    shot("home.webp", "")
    shot("overview.webp", f"{investigation}/overview")
    shot("research.webp", f"{investigation}/research")
    shot("sources.webp", f"{investigation}/sources", lambda: page.evaluate("document.querySelector('#claim-search').scrollIntoView({block:'start'}); window.scrollBy(0, -150)"))
    shot("connections.webp", f"{investigation}/connections", lambda: named_node(page).click())
    shot("graph.webp", f"{investigation}/connections", lambda: named_node(page).click(), element=".graph-wrap")
    shot("timeline.webp", f"{investigation}/timeline")
    shot("conflicts.webp", f"{demo}/sources", lambda: page.evaluate("document.querySelector('#conflicts').scrollIntoView({block:'start'}); window.scrollBy(0, -40)"))
    shot("settings.webp", f"{investigation}/overview", lambda: page.click("[data-action=settings]"))
    context.close()
    phone_shot(browser, demo, temp)


def named_node(page):
    """The node for the telescope if the run found it, otherwise the most mentioned name."""
    wanted = page.locator(".graph-node.entity", has_text="Big Ear")
    return wanted.first if wanted.count() else page.locator(".graph-node.entity").first


def phone_shot(browser, demo, temp):
    phone = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    phone.add_init_script(MET_THE_RABBIT)
    page = phone.new_page()
    page.goto(f"{BASE}/#/{demo}/overview")
    page.wait_for_selector(".overview-main")
    page.wait_for_timeout(700)
    page.screenshot(path=str(temp))
    save(temp, "phone.webp")
    phone.close()


def hero(browser):
    """The wordmark and tagline in the app's own font over the graph captured above."""
    page = browser.new_page(viewport={"width": 2100, "height": 900})
    page.goto((HERE / "hero.html").as_uri())
    page.wait_for_function("document.fonts.status === 'loaded' && [...document.images].every(i => i.complete)")
    page.wait_for_timeout(400)
    temp = RUN / "hero.png"
    page.screenshot(path=str(temp))
    save(temp, "hero.webp", quality=90)
    page.close()


def timelapse(frames, speed=3, longest=1.0, name="timelapse.gif", fps=10):
    """Three times real speed, ten frames a second, one shared palette. A still screen is held for a second at most."""
    listing = frames[0][1].parent / "frames.txt"
    lines = []
    for (stamp, path), (following, _) in zip(frames, frames[1:]):
        lines += [f"file '{path.as_posix()}'", f"duration {min(longest, max(.02, (following - stamp) / speed)):.3f}"]
    lines.append(f"file '{frames[-1][1].as_posix()}'")
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
    filters = f"fps={fps},scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing), "-filter_complex", filters, str(HERE / name)], check=True)
    print("wrote", name, round((HERE / name).stat().st_size / 1e6, 2), "MB from", len(frames), "frames")


def rabbit_film(frames):
    """The guide at real speed, 25 frames a second so the hop reads; he is given two seconds to be read."""
    timelapse(frames, speed=1, longest=2.2, name="rabbit.gif", fps=25)


def main():
    alone = sys.argv[1:] == ["rabbit"]      # only the guide's recording, on the app's own example
    server = start_server(example=alone)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel="chrome", headless=True)
            if alone:
                rabbit_film(rabbit(browser))
                return
            investigation, frames = record_run(browser)
            demo = post("/api/investigations", {"title": "Observatory log against the newsletter reprint",
                                                "description": "Two short passages pasted in to show how disagreeing sources are reported."})["id"]
            for name, text in DEMO:
                post("/api/ingest", {"investigation_id": demo, "name": name, "mime": "text/plain", "text": text})
            stills(browser, investigation, demo)
            hero(browser)
            hops = rabbit(browser)
            browser.close()
        timelapse(frames)
        rabbit_film(hops)
        state = json.load(urllib.request.urlopen(f"{BASE}/api/investigations/{investigation}"))
        counts = {}
        for record in state["records"]:
            counts[record["kind"]] = counts.get(record["kind"], 0) + 1
        (HERE / "run.json").write_text(json.dumps({"captured": time.strftime("%Y-%m-%d"), "question": QUESTION, "pages": PAGES, "records": counts}, indent=2) + "\n", encoding="utf-8")
        print("run:", counts)
    finally:
        server.terminate()


if __name__ == "__main__":
    main()
