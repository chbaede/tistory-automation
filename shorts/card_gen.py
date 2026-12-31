try:
    import truststore
    truststore.inject_into_ssl()
except ImportError:
    pass
import argparse
import asyncio
import html as html_lib
import json
import math
import re
import subprocess
from pathlib import Path
from playwright.async_api import async_playwright

DEFAULT_VOICE = "am_adam"  # 추천: am_adam(미국 남성), am_michael(미국 남성), af_heart(미국 여성), bm_george(영국 남성)
DEFAULT_TEMPLATE = Path("card_template.html")
DEFAULT_BGM = Path("bgm.mp3")

TRANSITION_DURATION = 0.35
PAD_AFTER_AUDIO = 0.15


def _star_points(cx: float, cy: float, outer_r: float, inner_r: float) -> str:
    """5각 별 폴리곤 좌표 생성 (항상 꼭짓점이 위를 향함)."""
    pts = []
    for i in range(10):
        angle = math.radians(-90 + i * 36)
        r = outer_r if i % 2 == 0 else inner_r
        pts.append(f"{cx + r * math.cos(angle):.1f},{cy + r * math.sin(angle):.1f}")
    return " ".join(pts)


def build_country_motif(country: str) -> str:
    """미국·독일·EU·영국 각각의 호감도 높고 깔끔한 미니멀 기하학 배경 (헤더·텍스트·푸터 완전 비간섭)."""
    if country == "us":
        # 미국: 우상단(배지 아래쪽) 절제된 5각 별 성좌 + 깔끔한 원호
        star_coords = [
            (850, 445, 14), (940, 420, 11), (1008, 480, 13),
            (895, 525, 12), (975, 570, 15), (825, 590, 10),
        ]
        stars_svg = "\n".join(
            f'<polygon points="{_star_points(x, y, r, r * 0.42)}" fill="rgba(186,230,253,0.17)" />'
            for x, y, r in star_coords
        )
        return f"""
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="965" cy="495" r="220" fill="none" stroke="rgba(147,197,253,0.10)" stroke-width="1.5" />
          <circle cx="965" cy="495" r="325" fill="none" stroke="rgba(147,197,253,0.06)" stroke-width="1.5" />
          {stars_svg}
        </svg>
        """

    if country == "de":
        # 독일: 모던 바우하우스(Bauhaus) 기하학 원호 & 정밀 선 디자인
        return """
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="960" cy="485" r="205" fill="none" stroke="rgba(251,191,36,0.14)" stroke-width="2" />
          <circle cx="960" cy="485" r="310" fill="none" stroke="rgba(251,191,36,0.065)" stroke-width="1.5" />
          <line x1="810" y1="355" x2="1080" y2="355" stroke="rgba(251,191,36,0.09)" stroke-width="1.5" />
          <line x1="960" y1="280" x2="960" y2="690" stroke="rgba(251,191,36,0.08)" stroke-width="1.5" />
          <circle cx="960" cy="485" r="9" fill="rgba(251,191,36,0.24)" />
        </svg>
        """

    if country == "eu":
        # EU: 우상단(헤더 배지 아래) 공식 30° 정립 12개 황금 별 링
        cx, cy, radius = 945.0, 505.0, 192.0
        stars_svg = []
        for i in range(12):
            ang = math.radians(-90 + i * 30)
            sx = cx + radius * math.cos(ang)
            sy = cy + radius * math.sin(ang)
            stars_svg.append(
                f'<polygon points="{_star_points(sx, sy, 20, 8.0)}" fill="rgba(253,224,71,0.19)" />'
            )
        return f"""
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="{cx:.0f}" cy="{cy:.0f}" r="{radius + 50:.0f}" fill="none" stroke="rgba(253,224,71,0.08)" stroke-width="1.5" />
          <circle cx="{cx:.0f}" cy="{cy:.0f}" r="{radius - 50:.0f}" fill="none" stroke="rgba(147,197,253,0.08)" stroke-width="1.5" />
          {"".join(stars_svg)}
        </svg>
        """

    if country == "uk":
        # 영국: 웨스트민스터 헤리티지 미세 기하학 원호 & 다이아몬드 세공선 (붉은 X자 연상 완전 배제)
        return """
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <g transform="translate(955, 495)">
            <circle cx="0" cy="0" r="205" fill="none" stroke="rgba(248,250,252,0.11)" stroke-width="1.5" />
            <circle cx="0" cy="0" r="300" fill="none" stroke="rgba(165,180,252,0.07)" stroke-width="1.5" />
            <rect x="-142" y="-142" width="284" height="284" transform="rotate(45)" fill="none" stroke="rgba(248,250,252,0.085)" stroke-width="1.5" />
            <rect x="-96" y="-96" width="192" height="192" fill="none" stroke="rgba(225,29,72,0.18)" stroke-width="1.5" />
            <circle cx="0" cy="0" r="7" fill="rgba(248,250,252,0.24)" />
          </g>
        </svg>
        """

    return ""


COUNTRY_THEMES = {
    "us": {
        "css_class": "country-us",
        "label": "UNITED STATES",
        "flag": "🇺🇸",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#2563eb;flex:2.2;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:0.8;"></div>'
            '<div class="ribbon-seg" style="background:#e11d48;flex:1.8;"></div>'
        ),
    },
    "de": {
        "css_class": "country-de",
        "label": "GERMANY",
        "flag": "🇩🇪",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#1e293b;"></div>'
            '<div class="ribbon-seg" style="background:#dc2626;"></div>'
            '<div class="ribbon-seg" style="background:#fbbf24;"></div>'
        ),
    },
    "eu": {
        "css_class": "country-eu",
        "label": "EUROPEAN UNION",
        "flag": "🇪🇺",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#1d4ed8;flex:2;"></div>'
            '<div class="ribbon-seg" style="background:#facc15;flex:1.2;"></div>'
            '<div class="ribbon-seg" style="background:#1d4ed8;flex:2;"></div>'
        ),
    },
    "uk": {
        "css_class": "country-uk",
        "label": "UNITED KINGDOM",
        "flag": "🇬🇧",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#1e3a8a;flex:2;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:0.45;"></div>'
            '<div class="ribbon-seg" style="background:#e11d48;flex:1.3;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:0.45;"></div>'
            '<div class="ribbon-seg" style="background:#1e3a8a;flex:2;"></div>'
        ),
    },
}

FLAG_TO_COUNTRY = {
    "🇺🇸": "us",
    "🇩🇪": "de",
    "🇬🇧": "uk",
    "🇪🇺": "eu",
    "🇫🇷": "eu",
    "🇳🇱": "eu",
    "🇪🇸": "eu",
    "🇮🇹": "eu",
    "🇮🇪": "eu",
    "🇦🇹": "eu",
    "🇧🇪": "eu",
    "🇵🇱": "eu",
    "🇸🇪": "eu",
}

FLAG_CUSTOM_LABEL = {
    "🇫🇷": "FRANCE · EU",
    "🇳🇱": "NETHERLANDS · EU",
    "🇪🇸": "SPAIN · EU",
    "🇮🇹": "ITALY · EU",
    "🇮🇪": "IRELAND · EU",
}


def detect_country(data: dict, override: str = "auto") -> tuple[str, str]:
    """JSON의 region, flag, slug, title에서 국가 테마(us/de/eu/uk)와 표시 라벨을 판별."""
    if override and override != "auto" and override in COUNTRY_THEMES:
        return override, COUNTRY_THEMES[override]["label"]

    flag = str(data.get("flag", "")).strip()
    region = str(data.get("region", "")).strip().upper()
    text_blob = f"{data.get('slug', '')} {data.get('title', '')}".lower()

    if flag == "🇩🇪" or region == "DE" or re.search(r"\b(?:germany|german|deutschland|bluecard|mindestlohn|minijob|kindergeld)\b", text_blob):
        return "de", COUNTRY_THEMES["de"]["label"]

    if flag in FLAG_TO_COUNTRY:
        c = FLAG_TO_COUNTRY[flag]
        label = FLAG_CUSTOM_LABEL.get(flag, COUNTRY_THEMES[c]["label"])
        return c, label

    region_map = {"US": "us", "USA": "us", "UK": "uk", "GB": "uk", "DE": "de", "EU": "eu"}
    if region in region_map:
        c = region_map[region]
        return c, COUNTRY_THEMES[c]["label"]

    if re.search(r"\b(?:uk|britain|british|england|hmrc|gov\.uk)\b", text_blob):
        return "uk", COUNTRY_THEMES["uk"]["label"]
    if re.search(r"\b(?:us|usa|irs|medicare|social[-_ ]security|hud|uscis|401k)\b", text_blob):
        return "us", COUNTRY_THEMES["us"]["label"]
    if re.search(r"\b(?:eu|europe|european|etias|schengen|netherlands|france|spain)\b", text_blob):
        return "eu", COUNTRY_THEMES["eu"]["label"]

    return "eu", COUNTRY_THEMES["eu"]["label"]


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
    country_override: str = "auto",
    cards_only: bool = False,
):
    out_dir.mkdir(parents=True, exist_ok=True)
    country_key, region_label = detect_country(data, country_override)
    theme_cfg = COUNTRY_THEMES[country_key]
    motif_svg = build_country_motif(country_key)
    print(f"Theme detected: {country_key.upper()} ({region_label})")

    pipeline = None
    if not cards_only:
        import numpy as np
        import soundfile as sf
        from kokoro import KPipeline
        lang_code = "b" if voice.startswith("b") else "a"  # 'a' = 미국식 영어, 'b' = 영국식 영어
        pipeline = KPipeline(lang_code=lang_code)

    template = template_path.read_text(encoding="utf-8")
    cards = data["cards"]
    total = len(cards)
    clips = []
    durations = []

    async with async_playwright() as p:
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
            flag_str = data.get("flag") or theme_cfg["flag"]
            brand_text = str(data.get("brand", "GLOBAL POLICY BRIEF")).strip()
            blog_display = str(data.get("blog_url", "https://policy.yocto.co.kr/")).replace("https://", "").replace("http://", "")

            html = (
                template
                .replace("{{COUNTRY_CLASS}}", theme_cfg["css_class"])
                .replace("{{COUNTRY_RIBBON}}", theme_cfg["ribbon"])
                .replace("{{COUNTRY_MOTIF}}", motif_svg)
                .replace("{{REGION_LABEL}}", html_lib.escape(region_label))
                .replace("{{THEME_CLASS}}", theme)
                .replace("{{SEGMENTS}}", segments_html)
                .replace("{{FLAG}}", html_lib.escape(flag_str))
                .replace("{{BRAND}}", html_lib.escape(brand_text))
                .replace("{{BADGE}}", html_lib.escape(str(card["badge"])))
                .replace("{{HEADLINE}}", html_lib.escape(str(card["headline"])))
                .replace("{{HIGHLIGHT}}", html_lib.escape(str(card["highlight"])))
                .replace("{{SUBTEXT}}", html_lib.escape(str(card["subtext"])))
                .replace("{{BLOG_URL}}", html_lib.escape(blog_display))
                .replace("{{INDEX}}", str(idx))
                .replace("{{TOTAL}}", str(total))
            )

            png_path = out_dir / f"card_{idx}.png"
            await page.set_content(html)
            await page.screenshot(path=str(png_path))

            if cards_only:
                continue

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

    if cards_only:
        print(f"Done (cards only)! Saved {total} PNG cards to: {out_dir}")
        return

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
    parser = argparse.ArgumentParser(description="Generate vertical short-form video from JSON with country themes (US/DE/EU/UK).")
    parser.add_argument("json_path", type=Path, help="Input JSON file path")
    parser.add_argument("-o", "--out-dir", type=Path, default=None, help="Output directory (default: output/<slug>)")
    parser.add_argument("-t", "--template", type=Path, default=DEFAULT_TEMPLATE, help="HTML template path")
    parser.add_argument("-b", "--bgm", type=Path, default=DEFAULT_BGM, help="BGM mp3 path")
    parser.add_argument("-v", "--voice", type=str, default=DEFAULT_VOICE, help="Kokoro voice name (am_adam, am_michael, af_heart, bm_george)")
    parser.add_argument(
        "-c", "--country",
        type=str,
        choices=["auto", "us", "de", "eu", "uk"],
        default="auto",
        help="Force country theme (default: auto-detect from region/flag/slug)",
    )
    parser.add_argument(
        "--cards-only",
        action="store_true",
        help="Render only PNG cards without TTS audio or MP4 encoding (fast preview/Threads mode)",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    payload = json.loads(args.json_path.read_text(encoding="utf-8"))
    slug = payload.get("slug") or args.json_path.stem
    payload["slug"] = slug
    out_dir = args.out_dir or Path("output") / slug
    asyncio.run(
        render_cards_and_audio(
            payload,
            out_dir,
            args.template,
            args.bgm,
            args.voice,
            country_override=args.country,
            cards_only=args.cards_only,
        )
    )
