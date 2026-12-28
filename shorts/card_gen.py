import truststore
truststore.inject_into_ssl()
import argparse
import asyncio
import json
import subprocess
from pathlib import Path
import numpy as np
import soundfile as sf
from kokoro import KPipeline
from playwright.async_api import async_playwright

#DEFAULT_VOICE = "en-US-AriaNeural"
#DEFAULT_VOICE = "en-US-BrianMultilingualNeural"
DEFAULT_VOICE = "am_adam"  # 추천: am_adam(남성), am_michael(남성), af_heart(여성)
DEFAULT_TEMPLATE = Path("card_template.html")
DEFAULT_BGM = Path("bgm.mp3")

TRANSITION_DURATION = 0.35
PAD_AFTER_AUDIO = 0.15


def get_audio_duration(audio_path: Path) -> float:
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(audio_path)
    ]
    result = subprocess.run(cmd, capture_output=True, text=True, check=True)
    return float(result.stdout.strip())


async def render_cards_and_audio(
    data: dict,
    out_dir: Path,
    template_path: Path,
    bgm_path: Path,
    voice: str,
):
    out_dir.mkdir(parents=True, exist_ok=True)
    pipeline = KPipeline(lang_code="a")  # 'a' = 미국식 영어, 'b' = 영국식 영어
    template = template_path.read_text(encoding="utf-8")
    cards = data["cards"]
    total = len(cards)
    clips = []
    durations = []

    async with async_playwright() as p:
        # Playwright Chromium이 없다면 channel="chrome" 추가
        browser = await p.chromium.launch()
        page = await browser.new_page(viewport={"width": 1080, "height": 1920})

        for idx, card in enumerate(cards, start=1):
            theme_map = {
                "hook": "theme-hook",
                "point": "theme-point",
                "warning": "theme-warning",
                "cta": "theme-cta",
            }
            theme = theme_map.get(card["type"], "theme-point")
            segments_html = "".join(
                f'<div class="seg{" active" if s <= idx else ""}"></div>'
                for s in range(1, total + 1)
            )
            watermark = f"{idx:02d}"
            brand_text = f"{data.get('flag', '')} {data['brand']}".strip()
            html = (
                template
                .replace("{{THEME_CLASS}}", theme)
                .replace("{{SEGMENTS}}", segments_html)
                .replace("{{WATERMARK}}", watermark)
                .replace("{{BRAND}}", brand_text)
                .replace("{{BADGE}}", card["badge"])
                .replace("{{HEADLINE}}", card["headline"])
                .replace("{{HIGHLIGHT}}", card["highlight"])
                .replace("{{SUBTEXT}}", card["subtext"])
                .replace("{{BLOG_URL}}", data["blog_url"].replace("https://", ""))
                .replace("{{INDEX}}", str(idx))
                .replace("{{TOTAL}}", str(total))
            )

            png_path = out_dir / f"card_{idx}.png"
            await page.set_content(html)
            await page.screenshot(path=str(png_path))

            audio_path = out_dir / f"audio_{idx}.wav"
            generator = pipeline(card["narration"], voice=voice, speed=1.08)
            chunks = [audio for _, _, audio in generator]
            sf.write(str(audio_path), np.concatenate(chunks), 24000)

            audio_len = get_audio_duration(audio_path)
            clip_len = audio_len + PAD_AFTER_AUDIO + (TRANSITION_DURATION if idx < total else 0.4)
            clip_path = out_dir / f"clip_{idx}.mp4"
            subprocess.run([
                "ffmpeg", "-y",
                "-loop", "1", "-i", str(png_path),
                "-i", str(audio_path),
                "-c:v", "libx264", "-tune", "stillimage",
                "-pix_fmt", "yuv420p", "-r", "30",
                "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
                "-t", f"{clip_len:.2f}",
                str(clip_path)
            ], check=True)
            clips.append(clip_path)
            durations.append(clip_len)

        await browser.close()

    inputs = []
    for clip in clips:
        inputs.extend(["-i", str(clip)])

    filter_parts = []
    offset = 0.0
    prev_v = "[0:v]"
    prev_a = "[0:a]"

    transitions = ["slideleft", "fade", "wipeleft", "slideright", "smoothleft"]
    for i in range(1, len(clips)):
        offset += durations[i - 1] - TRANSITION_DURATION
        next_v = f"[v{i}]"
        next_a = f"[a{i}]"
        trans = transitions[(i - 1) % len(transitions)]
        filter_parts.append(
            f"{prev_v}[{i}:v]xfade=transition={trans}:duration={TRANSITION_DURATION}:offset={offset:.2f}{next_v}"
        )
        filter_parts.append(
            f"{prev_a}[{i}:a]acrossfade=d={TRANSITION_DURATION}{next_a}"
        )
        prev_v = next_v
        prev_a = next_a

    merged_mp4 = out_dir / f"{data['slug']}_merged.mp4"
    subprocess.run([
        "ffmpeg", "-y",
        *inputs,
        "-filter_complex", ";".join(filter_parts),
        "-map", prev_v, "-map", prev_a,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30",
        "-c:a", "aac", "-b:a", "192k",
        str(merged_mp4)
    ], check=True)

    final_mp4 = out_dir / f"{data['slug']}.mp4"
    if bgm_path.exists():
        total_dur = get_audio_duration(merged_mp4)
        fade_start = max(0.0, total_dur - 1.5)
        subprocess.run([
            "ffmpeg", "-y",
            "-i", str(merged_mp4),
            "-stream_loop", "-1", "-i", str(bgm_path),
            "-filter_complex",
            f"[1:a]volume=0.12,afade=t=out:st={fade_start:.2f}:d=1.5[bgm];"
            f"[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]",
            "-map", "0:v", "-map", "[aout]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            "-shortest",
            str(final_mp4)
        ], check=True)
    else:
        merged_mp4.rename(final_mp4)
        print(f"Tip: '{bgm_path}' 파일이 없어 BGM 없이 생성했습니다.")

    print(f"Done! Output: {final_mp4}")


def parse_args():
    parser = argparse.ArgumentParser(description="Generate vertical short-form video from JSON.")
    parser.add_argument("json_path", type=Path, help="Input JSON file path")
    parser.add_argument("-o", "--out-dir", type=Path, default=None, help="Output directory (default: output/<slug>)")
    parser.add_argument("-t", "--template", type=Path, default=DEFAULT_TEMPLATE, help="HTML template path")
    parser.add_argument("-b", "--bgm", type=Path, default=DEFAULT_BGM, help="BGM mp3 path")
    parser.add_argument("-v", "--voice", type=str, default=DEFAULT_VOICE, help="Kokoro voice name (am_adam, am_michael, af_heart)")
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    payload = json.loads(args.json_path.read_text(encoding="utf-8"))
    slug = payload.get("slug") or args.json_path.stem
    payload["slug"] = slug
    out_dir = args.out_dir or Path("output") / slug
    asyncio.run(render_cards_and_audio(payload, out_dir, args.template, args.bgm, args.voice))
