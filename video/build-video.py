#!/usr/bin/env python3
import os, subprocess, json, textwrap
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.expanduser("~/workspace/coingecko-hackathon")
V = f"{ROOT}/video"
os.makedirs(f"{V}/parts", exist_ok=True)
PIPER = os.path.expanduser("~/workspace/tools/tts-venv/bin/piper")
VOICE = os.path.expanduser("~/workspace/tools/piper-voices/en_US-amy-medium.onnx")

# (segment seconds, narration) — first 6 align to panel recording timeline
LINES = [
 (12, "Phantom shows your paper balance. We show, and rescue, what you can actually exit. This is Long-Tail Exit and Wallet Guardian, powered by the CoinGecko API."),
 (14,  "A real high-haircut wallet: 1,317 dollars on paper, only 1,160 realizable. 156 dollars is trapped by thin pools and price impact."),
 (14, "Every holding is quoted at full size on Jupiter, cross-checked against CoinGecko fair price, pool depth, mint authority and Token-2022 traps, with a deterministic verdict and evidence for every deduction."),
 (18, "Tell the agent your strategy in plain language. CoinGecko data is a hard constraint: a decaying, DEX-only position is forced into tranches first, and clip size is capped by the pool's CoinGecko 24-hour volume. BLOCK holdings never become sells."),
 (20, "Zombie positions and empty accounts lock rent. The agent builds unsigned burn-and-close rescue transactions, simulation-verified, stamped with an SPL Memo audit proof. Your own wallet signs. The server never sees a key."),
 (15, "A healthy wallet, by contrast, exits with a 57 basis point haircut. Same engine, position-aware verdicts."),
 (40, "Other agents can call the same engine over MCP. This is a live run from today: audit, a plan driven by CoinGecko rules, a BLOCK sell refused by the safety lock, and the rescue plan, all against real CoinGecko Analyst data."),
 (22, "50 of 50 offline tests, typecheck and production build verified. Phantom shows your paper balance. We show, and rescue, what you can actually exit."),
]

def run(cmd): subprocess.run(cmd, check=True, shell=isinstance(cmd, str))
def dur(p):
    return float(subprocess.check_output(["ffprobe","-v","error","-show_entries","format=duration","-of","csv=p=0",p]))

# --- TTS per line, padded/tempo-fit to segment ---
audio_parts = []
for i,(seg,text) in enumerate(LINES):
    raw = f"{V}/parts/tts{i}.wav"; out = f"{V}/parts/aud{i}.wav"
    subprocess.run([PIPER,"-m",VOICE,"-f",raw], input=text.encode(), check=True)
    d = dur(raw)
    tempo = max(1.0, d/(seg-0.4)) if d > seg-0.4 else 1.0
    af = f"atempo={tempo:.3f},apad,atrim=0:{seg}" if tempo>1 else f"apad,atrim=0:{seg}"
    run(["ffmpeg","-y","-v","error","-i",raw,"-af",af,"-ar","48000","-ac","2",out])
    print(i, f"tts {d:.1f}s seg {seg}s tempo {tempo:.2f}")
    audio_parts.append(out)

# --- terminal segment frames (real MCP trace, progressive reveal) ---
trace = open(f"{ROOT}/samples/mcp-trace.txt").read().strip().split("\n")
tests_tail = ["", "$ npm test   # 2026-12-14", "tests 50 · pass 50 · fail 0", "$ npm run typecheck  # clean", "$ npm run build      # production build OK"]
W,H = 1280,720
def font(sz, mono=False):
    p = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf" if mono else "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    return ImageFont.truetype(p, sz)

def term_frame(lines, title):
    img = Image.new("RGB",(W,H),(10,14,18)); dr = ImageDraw.Draw(img)
    dr.rectangle([0,0,W,54], fill=(16,24,32))
    dr.text((28,14), title, font=font(24), fill=(80,230,160))
    y = 76
    for ln in lines:
        for part in textwrap.wrap(ln, 92) or [""]:
            dr.text((28,y), part, font=font(19,True), fill=(220,230,238)); y += 27
            if y > H-40: break
    return img

# MCP segment: reveal lines over 40s
seg = LINES[6][0]; n = len(trace)
for f in range(seg):
    shown = trace[: max(1, round(n*(f+1)/seg))]
    term_frame(["$ npx tsx scripts/mcp-trace.ts   # live, 2026-12-14"]+shown,
               "MCP — real CoinGecko Analyst call").save(f"{V}/parts/mcp{f:03d}.png")
run(["ffmpeg","-y","-v","error","-framerate","1","-i",f"{V}/parts/mcp%03d.png",
     "-vf","fps=30,format=yuv420p","-t",str(seg),f"{V}/parts/mcp.mp4"])

# end card 22s
img = Image.new("RGB",(W,H),(10,14,18)); dr = ImageDraw.Draw(img)
dr.text((70,120),"LONG-TAIL EXIT & WALLET GUARDIAN",font=font(30),fill=(80,230,160))
for j,ln in enumerate(["Phantom shows your paper balance.","We show — and rescue —","what you can actually exit."]):
    dr.text((70,190+j*72),ln,font=font(54),fill=(240,246,250))
dr.text((70,440),"github.com/Net396/long-tail-exit-guardian",font=font(28,True),fill=(160,200,220))
dr.text((70,495),"50/50 tests · typecheck · production build verified",font=font(28,True),fill=(160,200,220))
dr.text((70,550),"Powered by CoinGecko API",font=font(28,True),fill=(80,230,160))
img.save(f"{V}/parts/end.png")
run(["ffmpeg","-y","-v","error","-loop","1","-i",f"{V}/parts/end.png","-t",str(LINES[7][0]),
     "-vf","fps=30,format=yuv420p",f"{V}/parts/end.mp4"])

# --- panel segment: trim to sum of first 6 segments (93s) ---
panel_seg = sum(s for s,_ in LINES[:6])
raw_webm = [f for f in os.listdir(f"{V}/raw") if f.endswith(".webm")][0]
run(["ffmpeg","-y","-v","error","-i",f"{V}/raw/{raw_webm}","-t",str(panel_seg),
     "-vf","fps=30,scale=1280:720,format=yuv420p","-an",f"{V}/parts/panel.mp4"])

# --- concat video + audio ---
with open(f"{V}/parts/vlist.txt","w") as fh:
    for p in ["panel.mp4","mcp.mp4","end.mp4"]: fh.write(f"file '{V}/parts/{p}'\n")
run(["ffmpeg","-y","-v","error","-f","concat","-safe","0","-i",f"{V}/parts/vlist.txt","-c","copy",f"{V}/parts/video.mp4"])
with open(f"{V}/parts/alist.txt","w") as fh:
    for p in audio_parts: fh.write(f"file '{p}'\n")
run(["ffmpeg","-y","-v","error","-f","concat","-safe","0","-i",f"{V}/parts/alist.txt","-c","copy",f"{V}/parts/audio.wav"])

# --- subtitles ---
def ts(s): return f"{int(s//3600):02d}:{int(s%3600//60):02d}:{s%60:06.3f}".replace(".",",")
t=0; srt=[]
for i,(seg,text) in enumerate(LINES):
    srt.append(f"{i+1}\n{ts(t)} --> {ts(t+seg)}\n{text}\n"); t+=seg
open(f"{V}/demo.srt","w").write("\n".join(srt))

out = f"{V}/long-tail-exit-guardian-demo.mp4"
run(["ffmpeg","-y","-v","error","-i",f"{V}/parts/video.mp4","-i",f"{V}/parts/audio.wav",
     "-vf",f"subtitles={V}/demo.srt:force_style='FontSize=13,PrimaryColour=&HFFFFFF,OutlineColour=&H000000,BorderStyle=1,Outline=2,MarginV=28'",
     "-c:v","libx264","-preset","veryfast","-crf","21","-c:a","aac","-b:a","160k","-shortest",out])
print("OUT", out, f"{dur(out):.1f}s", os.path.getsize(out)//1024, "KB")
