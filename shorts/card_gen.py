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
    """미국·독일·EU·영국 각각의 상징을 절제된 에디토리얼 SVG 배경으로 생성."""
    if country == "us":
        # 미국: 하단 우측 별 성좌(Stars) + 수평 스트라이프 건축선 (상단 워터마크 숫자와 분리)
        star_coords = [
            (660, 1285, 25), (785, 1285, 25), (910, 1285, 25),
            (722, 1380, 25), (847, 1380, 25), (972, 1380, 25),
            (660, 1475, 25), (785, 1475, 25), (910, 1475, 25),
            (722, 1570, 25), (847, 1570, 25), (972, 1570, 25),
        ]
        stars_svg = "\n".join(
            f'<polygon points="{_star_points(x, y, r, r * 0.4)}" fill="rgba(255,255,255,0.105)" />'
            for x, y, r in star_coords
        )
        stripes_svg = "\n".join(
            f'<rect x="0" y="{1340 + i * 74}" width="1080" height="22" fill="rgba(220,38,38,0.065)" />'
            for i in range(7)
        )
        return f"""
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          {stripes_svg}
          <rect x="600" y="1225" width="440" height="405" rx="28" fill="rgba(29,78,216,0.12)" stroke="rgba(147,197,253,0.14)" stroke-width="2" />
          {stars_svg}
        </svg>
        """

    if country == "de":
        # 독일: 브란덴부르크 문 기하학 열주(Colonnade) 실루엣 + 하단 흑·적·금 미세 건축선
        cols = [550, 628, 706, 784, 862, 940]
        columns_svg = "\n".join(
            f'<rect x="{x}" y="1295" width="30" height="310" rx="3" fill="rgba(245,184,0,0.08)" stroke="rgba(245,184,0,0.14)" stroke-width="1.5" />'
            for x in cols
        )
        return f"""
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <!-- Brandenburg Gate inspired architectural colonnade -->
          <rect x="650" y="1175" width="218" height="44" rx="4" fill="rgba(245,184,0,0.085)" />
          <rect x="520" y="1225" width="478" height="34" rx="3" fill="rgba(245,184,0,0.095)" />
          <rect x="534" y="1264" width="450" height="24" fill="rgba(220,38,38,0.09)" />
          {columns_svg}
          <rect x="500" y="1608" width="520" height="20" rx="3" fill="rgba(245,184,0,0.11)" />
          <!-- Subtle Schwarz-Rot-Gold architectural lines -->
          <line x1="0" y1="1685" x2="1080" y2="1685" stroke="rgba(255,255,255,0.06)" stroke-width="3" />
          <line x1="0" y1="1698" x2="1080" y2="1698" stroke="rgba(220,38,38,0.16)" stroke-width="4" />
          <line x1="0" y1="1712" x2="1080" y2="1712" stroke="rgba(245,184,0,0.18)" stroke-width="4" />
        </svg>
        """

    if country == "eu":
        # EU: 공식 유럽연합 기하학 — 30도 간격 정립(upright) 12개 황금 별 원형 링
        cx, cy, radius = 840.0, 1460.0, 290.0
        stars_svg = []
        for i in range(12):
            ang = math.radians(-90 + i * 30)
            sx = cx + radius * math.cos(ang)
            sy = cy + radius * math.sin(ang)
            stars_svg.append(
                f'<polygon points="{_star_points(sx, sy, 32, 12.8)}" fill="rgba(255,204,0,0.14)" />'
            )
        return f"""
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="{cx:.0f}" cy="{cy:.0f}" r="{radius + 70:.0f}" fill="none" stroke="rgba(255,204,0,0.07)" stroke-width="2" />
          <circle cx="{cx:.0f}" cy="{cy:.0f}" r="{radius - 70:.0f}" fill="none" stroke="rgba(255,204,0,0.06)" stroke-width="1.5" />
          {"".join(stars_svg)}
        </svg>
        """

    if country == "uk":
        # 영국: 유니언 잭(성 조지·성 앤드류·성 패트릭) 대각선 살타이어 & 십자 원형 엠블럼
        return """
        <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <defs>
            <clipPath id="uk-seal-clip">
              <circle cx="0" cy="0" r="315" />
            </clipPath>
          </defs>
          <g clip-path="url(#uk-seal-clip)" transform="translate(810, 1475)">
            <circle cx="0" cy="0" r="315" fill="rgba(1,33,105,0.22)" />
            <!-- Diagonal St. Andrew & St. Patrick saltire -->
            <line x1="-360" y1="-360" x2="360" y2="360" stroke="rgba(248,250,252,0.10)" stroke-width="48" />
            <line x1="-360" y1="-360" x2="360" y2="360" stroke="rgba(200,16,46,0.16)" stroke-width="18" />
            <line x1="360" y1="-360" x2="-360" y2="360" stroke="rgba(248,250,252,0.10)" stroke-width="48" />
            <line x1="360" y1="-360" x2="-360" y2="360" stroke="rgba(200,16,46,0.16)" stroke-width="18" />
            <!-- Upright St. George cross -->
            <line x1="0" y1="-360" x2="0" y2="360" stroke="rgba(248,250,252,0.12)" stroke-width="68" />
            <line x1="-360" y1="0" x2="360" y2="0" stroke="rgba(248,250,252,0.12)" stroke-width="68" />
            <line x1="0" y1="-360" x2="0" y2="360" stroke="rgba(200,16,46,0.20)" stroke-width="30" />
            <line x1="-360" y1="0" x2="360" y2="0" stroke="rgba(200,16,46,0.20)" stroke-width="30" />
          </g>
          <circle cx="810" cy="1475" r="315" fill="none" stroke="rgba(248,250,252,0.12)" stroke-width="2.5" />
          <circle cx="810" cy="1475" r="345" fill="none" stroke="rgba(200,16,46,0.14)" stroke-width="1.5" />
        </svg>
        """

    return ""


COUNTRY_THEMES = {
    "us": {
        "css_class": "country-us",
        "label": "UNITED STATES",
        "flag": "🇺🇸",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#b91c1c;flex:2;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:1;"></div>'
            '<div class="ribbon-seg" style="background:#1d4ed8;flex:2;"></div>'
        ),
    },
    "de": {
        "css_class": "country-de",
        "label": "GERMANY",
        "flag": "🇩🇪",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#1c1917;"></div>'
            '<div class="ribbon-seg" style="background:#dc2626;"></div>'
            '<div class="ribbon-seg" style="background:#f5b800;"></div>'
        ),
    },
    "eu": {
        "css_class": "country-eu",
        "label": "EUROPEAN UNION",
        "flag": "🇪🇺",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#003399;flex:2;"></div>'
            '<div class="ribbon-seg" style="background:#ffcc00;flex:1.2;"></div>'
            '<div class="ribbon-seg" style="background:#003399;flex:2;"></div>'
        ),
    },
    "uk": {
        "css_class": "country-uk",
        "label": "UNITED KINGDOM",
        "flag": "🇬🇧",
        "ribbon": (
            '<div class="ribbon-seg" style="background:#012169;flex:2;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:0.45;"></div>'
            '<div class="ribbon-seg" style="background:#c8102e;flex:1.4;"></div>'
            '<div class="ribbon-seg" style="background:#f8fafc;flex:0.45;"></div>'
            '<div class="ribbon-seg" style="background:#012169;flex:2;"></div>'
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

    # 1) 독일 국기나 명시적 DE/Germany 키워드는 EU보다 우선하여 독일 테마 적용
    if flag == "🇩🇪" or region == "DE" or re.search(r"\b(?:germany|german|deutschland|bluecard|mindestlohn|minijob|kindergeld)\b", text_blob):
        return "de", COUNTRY_THEMES["de"]["label"]

    # 2) 국기 기반 매핑
    if flag in FLAG_TO_COUNTRY:
        c = FLAG_TO_COUNTRY[flag]
        label = FLAG_CUSTOM_LABEL.get(flag, COUNTRY_THEMES[c]["label"])
        return c, label

    # 3) region 필드 매핑
    region_map = {"US": "us", "USA": "us", "UK": "uk", "GB": "uk", "DE": "de", "EU": "eu"}
    if region in region_map:
        c = region_map[region]
        return c, COUNTRY_THEMES[c]["label"]

    # 4) slug / title 텍스트 휴리스틱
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
            watermark = f"{idx:02d}"
            flag_str = data.get("flag") or theme_cfg["flag"]
            brand_text = f"{flag_str} {data.get('brand', 'GLOBAL POLICY BRIEF')}".strip()
            blog_display = str(data.get("blog_url", "https://policy.yocto.co.kr/")).replace("https://", "").replace("http://", "")

            html = (
                template
                .replace("{{COUNTRY_CLASS}}", theme_cfg["css_class"])
                .replace("{{COUNTRY_RIBBON}}", theme_cfg["ribbon"])
                .replace("{{COUNTRY_MOTIF}}", motif_svg)
                .replace("{{REGION_LABEL}}", html_lib.escape(region_label))
                .replace("{{THEME_CLASS}}", theme)
                .replace("{{SEGMENTS}}", segments_html)
                .replace("{{WATERMARK}}", watermark)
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
