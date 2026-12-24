#!/usr/bin/env python3
"""Render the ForxFlow walkthrough video from captured screenshots.

Usage: python3 scripts/render-walkthrough.py <shots_dir> <work_dir> <out.mp4> [--voice /path/model.onnx] [--only 01,05]
Narration is generated locally with Piper TTS; compositing with PIL; encoding with ffmpeg.
"""
import json, os, subprocess, sys, wave
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

W, H, FPS = 1920, 1080, 30
INK, PAPER, TEAL, AMBER = (27, 35, 48), (245, 247, 250), (15, 118, 110), (217, 119, 6)
LEAD, TAIL = 0.5, 0.9

# (id, screenshot or None for a card, on-screen caption, narration text). Narration spells some names phonetically for TTS.
SCENES = [
    ("01", None, "ForxFlow walkthrough", "Forks Flow is the automation platform for Web Forks Technology Limited. In the next few minutes you will see how to connect it to your tools, your A I agents, A W S, and your social media channels."),
    ("02", "02-home", "Home: your workspace at a glance", "After you sign in, Home shows your workspace, a getting-started checklist, and your recent runs. Every engineer gets a private workspace, and teams share a workspace like this one."),
    ("03", "03-templates", "Start from a template", "The fastest way to start is a template. Pick one, such as Forgejo to Mattermost, or the daily standup digest, and click Use template."),
    ("04", "04-editor", "Build and run on the canvas", "Templates open on the canvas. Each box is a step. Click Run, and each step lights up as it finishes, with the number of items it produced."),
    ("05", "05-editor-data", "See exactly what each step did", "Click any step and open the Data tab to see exactly what came in and what went out. There is no guessing."),
    ("06", "06-connections-grid", "Connect an app", "To connect an app, open Connections and click Add connection. Search for what you need: Mattermost, Taiga, Forgejo, Google Sheets, Gmail, Open A I, and many more."),
    ("07", "07-connect-mattermost", "Mattermost: server URL + bot token", "For Mattermost, paste your server address and a bot token, then click Save and test. Forks Flow encrypts the token and never shows it again."),
    ("08", "08-forgejo-webhook", "Forgejo: paste the webhook URL", "For source control, open the Forgejo trigger. Copy the production U R L into your repository's webhook settings, and keep the shared secret in a secret variable."),
    ("09", "09-steps-view", "Steps view for non-technical teammates", "Teammates who prefer plain language can switch to Steps view. It reads like a sentence: when this happens, do that. This one turns a Mattermost slash command into a Taiga ticket."),
    ("10", "10-aws-mcp-connection", "AWS MCP Server: SigV4 with an IAM role", "To connect A W S, add an M C P server connection. Use the A W S M C P Server endpoint, choose Sig V 4, and let it use this server's I A M role, so there are no long-lived keys to leak."),
    ("11", "11-agent-mcp", "Give an AI agent AWS tools", "Then give an A I agent step access to that server. Its tools become the agent's tools, and you can allow only the ones it needs, such as documentation search."),
    ("12", "12-developer-mcp", "Connect Claude, Codex, Hermes, Muse", "It works the other way too. On the Developer page, create a scoped A P I key, then add Forks Flow as an M C P server in Claude Code, Codex, Hermes, or Muse. Your agents can then list and run your workflows."),
    ("13", "13-social-calendar", "Social planner: every post on a calendar", "The Social planner works like Posteez. Connect your channels once, and see every scheduled post on a calendar."),
    ("14", "14-social-composer", "Write once, schedule ahead", "Write a post once, choose its channels, check the length for each platform, and schedule it ahead. Forks Flow publishes on time, and retries if a platform has a problem."),
    ("15", "15-execution-failed", "When a run fails: fix, then retry", "When a run fails, the execution page shows the exact step and the error. Fix the cause, then retry from the failed step, without running the whole workflow again."),
    ("16", "16-academy", "Academy: hands-on labs", "Finally, the Academy teaches all of this with hands-on labs that check your work automatically. Instructors can switch on teacher notes for every lab."),
    ("17", None, "Read the integration guide", "That is Forks Flow. For every connector, step by step, read the integration guide in the docs folder. Happy automating."),
]


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"command failed: {' '.join(cmd)}\n{r.stderr[-2000:]}")


def fonts(work):
    base = os.path.join(os.path.dirname(__file__), "..", "web", "node_modules", "@fontsource", "ibm-plex-sans", "files")
    out = {}
    for wt in ("400", "600", "700"):
        ttf = os.path.join(work, f"plex-{wt}.ttf")
        if not os.path.exists(ttf):
            f = TTFont(os.path.join(base, f"ibm-plex-sans-latin-{wt}-normal.woff")); f.flavor = None; f.save(ttf)
        out[wt] = ttf
    return out


def card(F, title, sub, foot):
    im = Image.new("RGB", (W, H), INK); d = ImageDraw.Draw(im)
    d.rectangle([160, 400, 172, 640], fill=TEAL)
    d.text((220, 380), title, font=ImageFont.truetype(F["700"], 112), fill=PAPER)
    d.text((224, 540), sub, font=ImageFont.truetype(F["400"], 44), fill=(170, 184, 200))
    d.text((224, 900), foot, font=ImageFont.truetype(F["600"], 30), fill=(120, 136, 156))
    return im


def caption(F, shot, n, total, text):
    """Screenshot scaled onto an ink frame, caption strip underneath: no UI is ever covered."""
    im = Image.new("RGB", (W, H), INK)
    sw, sh = 1664, 936
    sc = Image.open(shot).convert("RGB").resize((sw, sh), Image.LANCZOS)
    mask = Image.new("L", (sw, sh), 0); ImageDraw.Draw(mask).rounded_rectangle([0, 0, sw, sh], radius=14, fill=255)
    im.paste(sc, ((W - sw) // 2, 28), mask)
    d = ImageDraw.Draw(im)
    fs = ImageFont.truetype(F["600"], 30); f = ImageFont.truetype(F["600"], 40)
    step = f"Step {n} of {total}"; x = (W - sw) // 2; cy = 28 + sh + (H - 28 - sh) // 2
    d.rectangle([x, cy - 26, x + 8, cy + 26], fill=TEAL)
    d.text((x + 32, cy), step, font=fs, fill=(150, 200, 192), anchor="lm")
    d.text((x + 32 + d.textlength(step, font=fs) + 36, cy), text, font=f, fill=PAPER, anchor="lm")
    return im


def wav_seconds(p):
    with wave.open(p) as w: return w.getnframes() / w.getframerate()


def main():
    shots, work, out = sys.argv[1:4]
    voice = "/tmp/voices/en_US-lessac-medium.onnx"; only = None
    a = sys.argv[4:]
    if "--voice" in a: voice = a[a.index("--voice") + 1]
    if "--only" in a: only = set(a[a.index("--only") + 1].split(","))
    os.makedirs(work, exist_ok=True); F = fonts(work)
    from piper import PiperVoice
    pv = PiperVoice.load(voice)
    total = sum(1 for s in SCENES if s[1]); n = 0; parts = []; manifest = []
    for sid, shot, cap, text in SCENES:
        if shot: n += 1
        wav = os.path.join(work, f"{sid}.wav")
        if not os.path.exists(wav) or (only and sid in only):
            with wave.open(wav, "wb") as w: pv.synthesize_wav(text, w)
        dur = round(LEAD + wav_seconds(wav) + TAIL, 3)
        png = os.path.join(work, f"{sid}.png")
        if sid == "01": card(F, "ForxFlow", "Connect your apps, agents, AWS and social channels", "Web Forx Technology Limited").save(png)
        elif sid == "17": card(F, "Start building", "docs/INTEGRATION_GUIDE.md  ·  Academy  ·  Instructor manual", "Web Forx Technology Limited").save(png)
        else: caption(F, os.path.join(shots, shot + ".jpg"), n, total, cap).save(png)
        mp4 = os.path.join(work, f"{sid}.mp4"); tmp = os.path.join(work, f"{sid}.tmp.mp4")
        if only is None or sid in only or not os.path.exists(mp4):
            run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(FPS), "-i", png,
                 "-vf", f"format=yuv420p,loop=-1:1,trim=duration={dur},fade=t=in:st=0:d=0.3:color=0x1b2330",
                 "-r", str(FPS), "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p", tmp])
            os.replace(tmp, mp4)
        # audio padded to the scene's exact length
        pad = os.path.join(work, f"{sid}.pad.wav")
        run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav, "-af", f"adelay={int(LEAD*1000)}:all=1,apad,atrim=0:{dur}", "-ar", "22050", "-ac", "1", pad])
        parts.append((mp4, pad)); manifest.append({"scene": sid, "caption": cap, "seconds": dur, "narration": text})
    with open(os.path.join(work, "v.txt"), "w") as f: f.writelines(f"file '{os.path.abspath(p)}'\n" for p, _ in parts)
    with open(os.path.join(work, "a.txt"), "w") as f: f.writelines(f"file '{os.path.abspath(p)}'\n" for _, p in parts)
    vid = os.path.join(work, "video.mp4"); aud = os.path.join(work, "audio.wav")
    run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(work, "v.txt"), "-c", "copy", vid])
    run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", os.path.join(work, "a.txt"), "-c", "copy", aud])
    tmp = out + ".tmp.mp4"
    run(["ffmpeg", "-y", "-loglevel", "error", "-i", vid, "-i", aud, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
         "-c:a", "aac", "-b:a", "128k", "-af", "loudnorm=I=-16:TP=-1.5", "-movflags", "+faststart", "-shortest", tmp])
    os.replace(tmp, out)
    json.dump(manifest, open(os.path.join(work, "manifest.json"), "w"), indent=1)
    print(f"done {out}  scenes={len(parts)}  seconds={sum(m['seconds'] for m in manifest):.1f}")


if __name__ == "__main__":
    main()
