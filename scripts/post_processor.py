#!/usr/bin/env python3
"""
스마트인포 데스크 — 티스토리 복지 정책 자동화 후처리 & 품질 검증 엔진
외부 패키지 의존성 없이 Python 3 표준 라이브러리만으로 동작합니다.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import html
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "config" / "settings.json"
PROMPTS_DIR = ROOT_DIR / "prompts"
DATA_DIR = ROOT_DIR / "data"
POSTS_DIR = DATA_DIR / "posts"
MONTHS_DIR = DATA_DIR / "months"
POSTS_MANIFEST_PATH = DATA_DIR / "posts-manifest.json"
RUNS_DIR = DATA_DIR / "runs"
RUNS_MANIFEST_PATH = DATA_DIR / "runs-manifest.json"
INDEX_PATH = DATA_DIR / "posts-index.json"
RUNS_PATH = DATA_DIR / "runs.json"
HISTORY_PATH = DATA_DIR / "topics-history.json"
USAGE_PATH = DATA_DIR / "usage.json"

KST = dt.timezone(dt.timedelta(hours=9))
BERLIN_TZ = ZoneInfo("Europe/Berlin")

AI_CLICHE_PHRASES = [
    "결론적으로",
    "요약하자면",
    "살펴보겠습니다",
    "함께 알아보도록 하겠습니다",
    "다양한 혜택이 마련되어 있습니다",
    "지금까지 알아보았습니다",
    "이 글을 통해 알아보았습니다",
]

ADSENSE_VIOLATION_PHRASES = [
    "광고를 클릭",
    "배너를 클릭",
    "아래 광고를 눌러",
    "위 광고를 눌러",
    "광고를 눌러주세요",
    "클릭하시면 지원",
]


def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")


def load_settings() -> dict[str, Any]:
    return load_json(CONFIG_PATH, {})


LEGACY_BLOG_ALIAS = {"ko": "smartinfo-desk", "en": "global-policy"}


def resolve_blog_config(settings: dict[str, Any], blog_key: str | None) -> dict[str, Any]:
    blogs = settings.get("blogs", [])
    key = LEGACY_BLOG_ALIAS.get((blog_key or "").strip(), (blog_key or "").strip())
    for b in blogs:
        if b.get("id") == key:
            return b
    if blogs:
        return blogs[0]
    return {
        "id": "smartinfo-desk",
        "title": "SmartInfo Desk",
        "lang": "ko",
        "posts_per_day": 3,
        "min_chars_total": 4000,
        "min_words": 0,
        "topic_prompt": "prompts/topic-discovery-prompt.md",
        "post_prompt": "prompts/blog-post-prompt.md",
        "topic_schema": "schemas/topics.schema.json",
        "post_schema": "schemas/post.schema.json",
    }


def normalize_blog_id(blog_val: str | None, lang_val: str | None = None) -> str:
    val = (blog_val or "").strip()
    if val in LEGACY_BLOG_ALIAS:
        return LEGACY_BLOG_ALIAS[val]
    if val:
        return val
    return "global-policy" if lang_val == "en" else "smartinfo-desk"


def kst_now() -> dt.datetime:
    return dt.datetime.now(KST)


def is_encrypted_obj(obj: Any) -> bool:
    return (
        isinstance(obj, dict)
        and obj.get("v") == 1
        and isinstance(obj.get("ct"), str)
        and isinstance(obj.get("mac"), str)
    )


def month_of_date(date_str: str | None, fallback_iso: str | None = None) -> str:
    for raw in (date_str, fallback_iso):
        s = str(raw or "").strip()
        if re.match(r"^\d{4}-\d{2}", s):
            return s[:7]
    return kst_now().strftime("%Y-%m")


def month_of_run_berlin(run_entry: dict[str, Any]) -> str:
    iso = str(run_entry.get("finished_at") or run_entry.get("started_at") or "").strip()
    if iso:
        try:
            d = dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))
            if d.tzinfo is not None:
                return d.astimezone(BERLIN_TZ).strftime("%Y-%m")
            return d.strftime("%Y-%m")
        except Exception:
            if re.match(r"^\d{4}-\d{2}", iso):
                return iso[:7]
    return dt.datetime.now(BERLIN_TZ).strftime("%Y-%m")


def is_publish_run(run_entry: dict[str, Any]) -> bool:
    msg = str(run_entry.get("message") or "")
    if "푸시 및 암호화 연동 테스트" in msg:
        return False
    return int(run_entry.get("generated_count") or 0) > 0 or run_entry.get("status") in ("failed", "partial")


def find_post_file(post_id: str, date_str: str | None = None) -> Path | None:
    ym = month_of_date(date_str, post_id) if (date_str or re.match(r"^\d{4}-\d{2}", post_id)) else None
    if ym:
        cand = POSTS_DIR / ym / f"{post_id}.json"
        if cand.exists():
            return cand
    legacy = POSTS_DIR / f"{post_id}.json"
    if legacy.exists():
        return legacy
    if POSTS_DIR.exists():
        for p in POSTS_DIR.rglob(f"{post_id}.json"):
            return p
    return None


def summarize_month_posts(ym: str, posts: list[dict[str, Any]]) -> dict[str, Any]:
    published = 0
    pending = 0
    skipped = 0
    by_blog: dict[str, int] = {}
    for p in posts:
        st = p.get("status") or "pending"
        if st == "published":
            published += 1
        elif st == "skipped":
            skipped += 1
        else:
            pending += 1
        bid = normalize_blog_id(p.get("blog"), p.get("lang"))
        by_blog[bid] = by_blog.get(bid, 0) + 1
    return {
        "month": ym,
        "file": f"data/months/{ym}.json",
        "count": len(posts),
        "published": published,
        "pending": pending,
        "skipped": skipped,
        "by_blog": by_blog,
    }


def load_decrypted_month_posts() -> list[dict[str, Any]]:
    posts: list[dict[str, Any]] = []
    if MONTHS_DIR.exists():
        for shard in sorted(MONTHS_DIR.glob("*.json"), key=lambda p: p.name, reverse=True):
            obj = load_json(shard, None)
            if isinstance(obj, dict) and not is_encrypted_obj(obj):
                posts.extend(obj.get("posts", []))
        return posts
    if INDEX_PATH.exists():
        idx = load_json(INDEX_PATH, {})
        if isinstance(idx, dict) and not is_encrypted_obj(idx):
            return idx.get("posts", [])
    return posts


def save_month_posts_and_manifest(
    month_updates: dict[str, list[dict[str, Any]]],
    now_iso: str,
) -> dict[str, Any]:
    MONTHS_DIR.mkdir(parents=True, exist_ok=True)
    for ym, posts in month_updates.items():
        posts_sorted = sorted(
            posts,
            key=lambda x: (x.get("date", ""), x.get("created_at", "")),
            reverse=True,
        )
        save_json(
            MONTHS_DIR / f"{ym}.json",
            {
                "month": ym,
                "updated_at": now_iso,
                "total_posts": len(posts_sorted),
                "posts": posts_sorted,
            },
        )

    prev_manifest = load_json(POSTS_MANIFEST_PATH, {})
    if is_encrypted_obj(prev_manifest):
        prev_manifest = {}
    prev_by_month = {
        m.get("month"): m
        for m in prev_manifest.get("months", [])
        if isinstance(m, dict) and m.get("month")
    }

    months_meta: list[dict[str, Any]] = []
    for shard in sorted(MONTHS_DIR.glob("*.json"), key=lambda p: p.name, reverse=True):
        ym = shard.stem
        if ym in month_updates:
            months_meta.append(summarize_month_posts(ym, month_updates[ym]))
        else:
            obj = load_json(shard, None)
            if isinstance(obj, dict) and not is_encrypted_obj(obj):
                months_meta.append(summarize_month_posts(ym, obj.get("posts", [])))
            elif ym in prev_by_month:
                months_meta.append(prev_by_month[ym])

    total_posts = sum(int(m.get("count", 0)) for m in months_meta)
    status_counts = {
        "published": sum(int(m.get("published", 0)) for m in months_meta),
        "pending": sum(int(m.get("pending", 0)) for m in months_meta),
        "skipped": sum(int(m.get("skipped", 0)) for m in months_meta),
    }
    by_blog: dict[str, int] = {}
    for m in months_meta:
        for bid, cnt in (m.get("by_blog") or {}).items():
            by_blog[bid] = by_blog.get(bid, 0) + int(cnt)

    manifest = {
        "schema_version": 2,
        "updated_at": now_iso,
        "total_posts": total_posts,
        "status_counts": status_counts,
        "by_blog": by_blog,
        "months": months_meta,
    }
    save_json(POSTS_MANIFEST_PATH, manifest)
    return manifest


def save_month_runs_and_manifest(
    month_updates: dict[str, list[dict[str, Any]]],
    now_iso: str,
) -> dict[str, Any]:
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    for ym, runs in month_updates.items():
        runs_sorted = sorted(
            runs,
            key=lambda r: str(r.get("finished_at") or r.get("started_at") or ""),
            reverse=True,
        )
        save_json(
            RUNS_DIR / f"{ym}.json",
            {
                "month": ym,
                "updated_at": now_iso,
                "runs": runs_sorted,
            },
        )

    prev_manifest = load_json(RUNS_MANIFEST_PATH, {})
    if is_encrypted_obj(prev_manifest):
        prev_manifest = {}
    prev_by_month = {
        m.get("month"): m
        for m in prev_manifest.get("months", [])
        if isinstance(m, dict) and m.get("month")
    }

    months_meta: list[dict[str, Any]] = []
    for shard in sorted(RUNS_DIR.glob("*.json"), key=lambda p: p.name, reverse=True):
        ym = shard.stem
        if ym in month_updates:
            runs_list = month_updates[ym]
            months_meta.append(
                {
                    "month": ym,
                    "file": f"data/runs/{ym}.json",
                    "count": len(runs_list),
                    "publish_count": sum(1 for r in runs_list if is_publish_run(r)),
                }
            )
        else:
            obj = load_json(shard, None)
            if isinstance(obj, dict) and not is_encrypted_obj(obj):
                runs_list = obj.get("runs", [])
                months_meta.append(
                    {
                        "month": ym,
                        "file": f"data/runs/{ym}.json",
                        "count": len(runs_list),
                        "publish_count": sum(1 for r in runs_list if is_publish_run(r)),
                    }
                )
            elif ym in prev_by_month:
                months_meta.append(prev_by_month[ym])

    manifest = {
        "schema_version": 2,
        "updated_at": now_iso,
        "total_runs": sum(int(m.get("count", 0)) for m in months_meta),
        "total_publish_runs": sum(int(m.get("publish_count", m.get("count", 0))) for m in months_meta),
        "months": months_meta,
    }
    save_json(RUNS_MANIFEST_PATH, manifest)
    return manifest


def build_display_ad_html(settings: dict[str, Any], include_loader: bool) -> str:
    ad = settings.get("adsense", {})
    client = ad.get("client", "ca-pub-6854824605420161")
    slot = ad.get("display_slot", "9426228178")
    comment = ad.get("display_comment", "스마트인포_디스플레이광고")

    parts = [
        '<div class="sid-ad-slot sid-ad-display" style="margin: 32px 0; text-align: center;">'
    ]
    if include_loader and ad.get("include_loader_script", True):
        parts.append(
            f'<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client={client}"\n'
            '     crossorigin="anonymous"></script>'
        )
    parts.append(f"<!-- {comment} -->")
    parts.append(
        '<ins class="adsbygoogle"\n'
        '     style="display:block"\n'
        f'     data-ad-client="{client}"\n'
        f'     data-ad-slot="{slot}"\n'
        '     data-ad-format="auto"\n'
        '     data-full-width-responsive="true"></ins>\n'
        "<script>\n"
        "     (adsbygoogle = window.adsbygoogle || []).push({});\n"
        "</script>"
    )
    parts.append("</div>")
    return "\n".join(parts)


def build_multiplex_ad_html(settings: dict[str, Any]) -> str:
    ad = settings.get("adsense", {})
    client = ad.get("client", "ca-pub-6854824605420161")
    slot = ad.get("multiplex_slot", "3998220215")

    return "\n".join(
        [
            '<div class="sid-ad-slot sid-ad-multiplex" style="margin: 36px 0 12px; text-align: center;">',
            '<ins class="adsbygoogle"\n'
            '     style="display:block"\n'
            '     data-ad-format="autorelaxed"\n'
            f'     data-ad-client="{client}"\n'
            f'     data-ad-slot="{slot}"></ins>\n'
            "<script>\n"
            "     (adsbygoogle = window.adsbygoogle || []).push({});\n"
            "</script>",
            "</div>",
        ]
    )


def strip_raw_scripts_and_ads(raw_html: str) -> str:
    """모델이 임의로 넣은 script/ins 태그가 있다면 제거하고 깔끔한 상태에서 치환합니다."""
    cleaned = re.sub(r"<script\b[^>]*>.*?</script>", "", raw_html, flags=re.IGNORECASE | re.DOTALL)
    cleaned = re.sub(r"<ins\b[^>]*class=[\"']adsbygoogle[\"'][^>]*>.*?</ins>", "", cleaned, flags=re.IGNORECASE | re.DOTALL)
    return cleaned.strip()


def normalize_mobile_table_headers(html_body: str) -> str:
    """모바일 티스토리에서 어두운 <thead>/<th> 배경 위 검정 글씨로 깨지는 문제를 방지합니다."""
    dark_bg_re = re.compile(
        r"background(?:-color)?\s*:\s*(?:#0[0-9a-f]{2,5}|#1[0-9a-f]{2,5}|#2[0-9a-f]{2,5}|#3[0-9a-f]{2,5}|black|navy|rgb\(\s*[0-5]?\d\s*,)[^;\"']*;?",
        flags=re.IGNORECASE,
    )
    white_color_re = re.compile(
        r"(?<!background-)color\s*:\s*(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))[^;\"']*;?",
        flags=re.IGNORECASE,
    )

    def fix_thead(match: re.Match[str]) -> str:
        block = match.group(0)
        block = dark_bg_re.sub("background-color: #eff6ff;", block)
        block = white_color_re.sub("color: #1e3a8a;", block)

        def ensure_th_style(th_m: re.Match[str]) -> str:
            attrs = th_m.group(1) or ""
            style_m = re.search(r'style=(["\'])(.*?)\1', attrs, flags=re.IGNORECASE | re.DOTALL)
            if style_m:
                st = style_m.group(2).strip().rstrip(";")
                if not re.search(r"background(?:-color)?\s*:", st, flags=re.IGNORECASE):
                    st = f"background-color: #eff6ff; {st}"
                if not re.search(r"(?<!background-)color\s*:", st, flags=re.IGNORECASE):
                    st = f"{st}; color: #1e3a8a"
                new_attrs = attrs[: style_m.start()] + f'style="{st};"' + attrs[style_m.end() :]
                return f"<th{new_attrs}>"
            return f'<th{attrs} style="background-color: #eff6ff; color: #1e3a8a; font-weight: 700; padding: 12px 14px; border: 1px solid #cbd5e1; text-align: left;">'

        return re.sub(r"<th\b([^>]*)>", ensure_th_style, block, flags=re.IGNORECASE)

    return re.sub(r"<thead\b[^>]*>.*?</thead>", fix_thead, html_body, flags=re.IGNORECASE | re.DOTALL)


def inject_adsense(raw_html: str, settings: dict[str, Any]) -> str:
    body = normalize_mobile_table_headers(strip_raw_scripts_and_ads(raw_html))
    ad1 = build_display_ad_html(settings, include_loader=True)
    ad2 = build_display_ad_html(settings, include_loader=False)
    ad_multi = build_multiplex_ad_html(settings)

    if "<!-- AD_SLOT_DISPLAY_1 -->" in body:
        body = body.replace("<!-- AD_SLOT_DISPLAY_1 -->", ad1, 1)
    else:
        # 첫 번째 표 또는 첫 번째 h2 뒤에 자연스럽게 배치
        m = re.search(r"</table>\s*</div>|</table>", body, flags=re.IGNORECASE)
        if m:
            idx = m.end()
            body = body[:idx] + "\n" + ad1 + "\n" + body[idx:]
        else:
            m2 = re.search(r"</h2\s*>", body, flags=re.IGNORECASE)
            if m2:
                idx = m2.end()
                body = body[:idx] + "\n" + ad1 + "\n" + body[idx:]
            else:
                body = ad1 + "\n" + body

    if "<!-- AD_SLOT_DISPLAY_2 -->" in body:
        body = body.replace("<!-- AD_SLOT_DISPLAY_2 -->", ad2, 1)
    else:
        h2_matches = list(re.finditer(r"<h2\b", body, flags=re.IGNORECASE))
        if len(h2_matches) >= 4:
            idx = h2_matches[len(h2_matches) // 2].start()
            body = body[:idx] + "\n" + ad2 + "\n" + body[idx:]
        else:
            body = body + "\n" + ad2

    if "<!-- AD_SLOT_MULTIPLEX -->" in body:
        body = body.replace("<!-- AD_SLOT_MULTIPLEX -->", ad_multi, 1)
    else:
        last_div = body.rfind("</div>")
        if last_div != -1:
            body = body[:last_div] + "\n" + ad_multi + "\n" + body[last_div:]
        else:
            body = body + "\n" + ad_multi

    return body


def extract_plain_text(html_content: str) -> str:
    """광고 블록, 스크립트, 스타일, HTML 태그를 모두 제거한 순수 본문 텍스트를 추출합니다."""
    text = re.sub(
        r'<div class="sid-ad-slot[^>]*>.*?</div>',
        " ",
        html_content,
        flags=re.IGNORECASE | re.DOTALL,
    )
    text = re.sub(r"<script\b[^>]*>.*?</script>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<style\b[^>]*>.*?</style>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.DOTALL)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def korean_keyword_present(keyword: str, text: str) -> bool:
    if not keyword or not text:
        return False
    norm_text = re.sub(r"\s+", "", text)
    norm_kw = re.sub(r"\s+", "", keyword)
    if norm_kw in norm_text:
        return True
    # 공백·조사("2027" vs "2027년") 차이를 허용하는 핵심 토큰 기반 매칭
    tokens = [re.sub(r"년$", "", t) for t in re.split(r"\s+", keyword.strip()) if len(t) >= 2]
    if not tokens:
        return False
    matched = sum(1 for t in tokens if t in norm_text)
    return matched >= max(1, len(tokens) - 1) and (matched / len(tokens)) >= 0.7


def audit_post(post: dict[str, Any], html_with_ads: str, settings: dict[str, Any]) -> dict[str, Any]:
    plain_text = extract_plain_text(html_with_ads)
    char_total = len(plain_text)
    char_no_space = len(re.sub(r"\s+", "", plain_text))
    min_chars = int(settings.get("generation", {}).get("min_chars_total", 4000))

    h2_count = len(re.findall(r"<h2\b", html_with_ads, flags=re.IGNORECASE))
    h3_count = len(re.findall(r"<h3\b", html_with_ads, flags=re.IGNORECASE))
    has_table = bool(re.search(r"<table\b", html_with_ads, flags=re.IGNORECASE))
    has_faq = bool(
        re.search(
            r"FAQ|자주\s*묻는\s*질문|많이\s*(?:묻는|헷갈리는)\s*질문|Q\d*\.",
            plain_text,
            flags=re.IGNORECASE,
        )
    )
    has_official_links = bool(re.search(r"<a\s+[^>]*href=[\"']https?://", html_with_ads, flags=re.IGNORECASE))

    ad_cfg = settings.get("adsense", {})
    display_slot = ad_cfg.get("display_slot", "9426228178")
    multiplex_slot = ad_cfg.get("multiplex_slot", "3998220215")
    display_count = html_with_ads.count(f'data-ad-slot="{display_slot}"')
    multiplex_count = html_with_ads.count(f'data-ad-slot="{multiplex_slot}"')

    title = post.get("title", "")
    main_kw = post.get("main_keyword", "")
    meta_desc = post.get("meta_description", "")
    tags = post.get("tags", [])

    kw_in_title = korean_keyword_present(main_kw, title)
    kw_in_intro = korean_keyword_present(main_kw, plain_text[:320])
    cliches_found = [p for p in AI_CLICHE_PHRASES if p in plain_text]
    policy_flags = [p for p in ADSENSE_VIOLATION_PHRASES if p in plain_text]

    checks = [
        {
            "id": "length",
            "label": f"본문 분량 ({min_chars:,}자 이상)",
            "passed": char_total >= min_chars,
            "detail": f"공백 포함 {char_total:,}자 / 공백 제외 {char_no_space:,}자",
            "weight": 25,
        },
        {
            "id": "title_seo",
            "label": "제목 SEO & 핵심 키워드 배치",
            "passed": kw_in_title and 20 <= len(title) <= 55,
            "detail": f"제목 길이 {len(title)}자 · 메인 키워드 {'포함' if kw_in_title else '미포함'}",
            "weight": 15,
        },
        {
            "id": "intro_kw",
            "label": "도입부 핵심 키워드 노출",
            "passed": kw_in_intro,
            "detail": "첫 260자 내 메인 키워드 자연 노출" if kw_in_intro else "도입부 키워드 보강 권장",
            "weight": 10,
        },
        {
            "id": "structure",
            "label": "소제목·표·FAQ 가독성 구조",
            "passed": h2_count >= 5 and has_table and has_faq,
            "detail": f"H2 {h2_count}개 · H3 {h3_count}개 · 요약표 {'있음' if has_table else '없음'} · FAQ {'있음' if has_faq else '없음'}",
            "weight": 15,
        },
        {
            "id": "tags_meta",
            "label": "추천 태그 & 메타 설명",
            "passed": len(tags) >= 8 and 80 <= len(meta_desc) <= 170,
            "detail": f"태그 {len(tags)}개 · 메타 설명 {len(meta_desc)}자",
            "weight": 10,
        },
        {
            "id": "adsense",
            "label": "구글 애드센스 코드 삽입 및 정책 준수",
            "passed": display_count >= 2 and multiplex_count == 1 and len(policy_flags) == 0,
            "detail": f"디스플레이 {display_count}개 · 멀티플렉스 {multiplex_count}개 · 정책 위반 문구 {len(policy_flags)}건",
            "weight": 15,
        },
        {
            "id": "natural_tone",
            "label": "사람 같은 문체 & 공식 출처 신뢰도",
            "passed": len(cliches_found) == 0 and has_official_links,
            "detail": (
                f"AI 상투어 {len(cliches_found)}건 · 공식 출처 링크 {'포함' if has_official_links else '미포함'}"
            ),
            "weight": 10,
        },
    ]

    score = sum(c["weight"] for c in checks if c["passed"])
    # 부분 점수 반영 (글자수가 3,500자 이상이면 절반 인정)
    if not checks[0]["passed"] and char_total >= int(min_chars * 0.85):
        score += 12

    return {
        "seo_score": min(100, score),
        "char_count_total": char_total,
        "char_count_no_space": char_no_space,
        "reading_minutes": max(1, round(char_no_space / 450)),
        "h2_count": h2_count,
        "h3_count": h3_count,
        "has_table": has_table,
        "has_faq": has_faq,
        "has_official_links": has_official_links,
        "ads_display_count": display_count,
        "ads_multiplex_count": multiplex_count,
        "cliches_found": cliches_found,
        "policy_flags": policy_flags,
        "meets_length_target": char_total >= min_chars,
        "checks": checks,
    }


def make_slug(text: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9-]+", "-", text.lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    return slug[:48] or "welfare-post"


def cmd_render_topic_prompt(args: argparse.Namespace) -> None:
    settings = load_settings()
    blog_cfg = resolve_blog_config(settings, getattr(args, "blog", None))
    blog_id = blog_cfg["id"]
    lang = blog_cfg.get("lang", "ko")
    template = (ROOT_DIR / blog_cfg["topic_prompt"]).read_text(encoding="utf-8")
    now = kst_now()
    history = load_json(HISTORY_PATH, {"topics": []})
    recent = [
        t for t in history.get("topics", [])
        if normalize_blog_id(t.get("blog"), t.get("lang")) == blog_id
    ][:60]
    if recent:
        recent_lines = "\n".join(
            f"- [{t.get('date', '')}] {t.get('policy_name', '')} (keyword: {t.get('main_keyword', '')})"
            for t in recent
        )
    else:
        recent_lines = "- (No previous topics yet)" if lang == "en" else "- (아직 작성된 이력이 없습니다)"

    posts_count = args.count or blog_cfg.get("posts_per_day", 3)
    yesterday = now - dt.timedelta(days=1)
    rendered = (
        template.replace("{{TODAY_DATE}}", now.strftime("%Y-%m-%d"))
        .replace("{{YESTERDAY_DATE}}", yesterday.strftime("%Y-%m-%d"))
        .replace("{{TODAY_YEAR}}", now.strftime("%Y"))
        .replace("{{NEXT_YEAR}}", str(now.year + 1))
        .replace("{{POSTS_COUNT}}", str(posts_count))
        .replace("{{RECENT_TOPICS}}", recent_lines)
    )
    sys.stdout.write(rendered)


def _tokenize_for_match(text: str) -> set[str]:
    s = urllib.parse.unquote(str(text or "")).lower()
    s = re.sub(r"[^0-9a-z가-힣]+", " ", s)
    return {t for t in s.split() if len(t) >= 2}


def select_related_published_posts(blog_id: str, topic: dict[str, Any], limit: int = 8) -> str:
    """같은 블로그의 실제 발행된 글(published_url 보유) 중 현재 주제와 관련도 높은 후보 목록을 생성."""
    posts = load_decrypted_month_posts()
    if not posts:
        return "(없음)"

    topic_cat = str(topic.get("category") or "").strip().lower()
    topic_reg = str(topic.get("region") or "").strip().upper()
    topic_tokens = _tokenize_for_match(
        " ".join(
            [
                str(topic.get("policy_name") or ""),
                str(topic.get("main_keyword") or ""),
                " ".join(topic.get("sub_keywords") or []),
                str(topic.get("target_audience") or ""),
            ]
        )
    )

    scored: list[tuple[int, str, dict[str, Any]]] = []
    for p in posts:
        p_blog = p.get("blog") or ("global-policy" if p.get("lang") == "en" else "smartinfo-desk")
        if p_blog != blog_id:
            continue
        pub_url = str(p.get("published_url") or "").strip()
        if not pub_url.startswith("http"):
            continue
        if p.get("status") == "skipped":
            continue

        score = 0
        if topic_cat and str(p.get("category") or "").strip().lower() == topic_cat:
            score += 3
        if topic_reg and str(p.get("region") or "").strip().upper() == topic_reg:
            score += 2
        p_tokens = _tokenize_for_match(
            " ".join([str(p.get("title") or ""), str(p.get("main_keyword") or ""), " ".join(p.get("tags") or [])])
        )
        overlap = len(topic_tokens & p_tokens)
        score += min(6, overlap * 2)
        scored.append((score, str(p.get("date") or ""), p))

    if not scored:
        return "(없음)"

    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    # 관련도 높은 순으로 최대 limit개 전달 (프롬프트에서 자연스럽게 관련 있는 글만 골라 링크)
    selected = [p for _, _, p in scored[:limit]]
    lines = []
    for p in selected:
        reg_str = f" · Region: {p.get('region')}" if p.get("region") and p.get("region") != "KR" else ""
        lines.append(
            f"- {p.get('title', '')} (Category: {p.get('category', '')}{reg_str}) | URL: {p.get('published_url', '')}"
        )
    return "\n".join(lines)


def cmd_sync_sitemaps(args: argparse.Namespace) -> None:
    """각 블로그의 sitemap.xml에서 신규 발행 URL을 자동 수집해 월별 샤드(또는 레거시 인덱스)에 반영합니다."""
    settings = load_settings()
    blogs = settings.get("blogs", [])
    use_monthly = MONTHS_DIR.exists() and any(MONTHS_DIR.glob("*.json"))

    month_buckets: dict[str, list[dict[str, Any]]] = {}
    legacy_index: dict[str, Any] = {}
    if use_monthly:
        for shard in sorted(MONTHS_DIR.glob("*.json"), key=lambda p: p.name, reverse=True):
            obj = load_json(shard, None)
            if isinstance(obj, dict) and not is_encrypted_obj(obj):
                month_buckets[shard.stem] = obj.get("posts", [])
        if not month_buckets:
            print(json.dumps({"updated": 0}))
            return
    else:
        legacy_index = load_json(INDEX_PATH, {"updated_at": "", "total_posts": 0, "posts": []})
        if is_encrypted_obj(legacy_index) or not legacy_index.get("posts"):
            print(json.dumps({"updated": 0}))
            return
        month_buckets["__legacy__"] = legacy_index.get("posts", [])

    updated_total = 0
    dirty_months: set[str] = set()
    for b in blogs:
        base_url = str(b.get("url") or "").rstrip("/")
        if not base_url.startswith("http"):
            continue
        sitemap_url = f"{base_url}/sitemap.xml"
        try:
            proc = subprocess.run(
                ["curl", "-fsSL", "--max-time", "12", sitemap_url],
                capture_output=True,
                check=True,
            )
            root_xml = ET.fromstring(proc.stdout)
        except Exception:
            continue

        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        entry_urls = [
            (u.findtext("s:loc", "", ns) or "").strip()
            for u in root_xml.findall("s:url", ns)
            if "/entry/" in (u.findtext("s:loc", "", ns) or "")
            and "/m/entry/" not in (u.findtext("s:loc", "", ns) or "")
        ]
        if not entry_urls:
            continue

        url_tokens = [(u, _tokenize_for_match(u.split("/entry/", 1)[1])) for u in entry_urls]
        bid = b["id"]
        for ym, posts in month_buckets.items():
            for item in posts:
                item_blog = normalize_blog_id(item.get("blog"), item.get("lang"))
                if item_blog != bid or item.get("status") == "skipped":
                    continue
                if item.get("published_url"):
                    continue
                t_tokens = _tokenize_for_match(item.get("title", ""))
                best_url, best_score = "", 0.0
                for u, ut in url_tokens:
                    if not ut or not t_tokens:
                        continue
                    inter = len(t_tokens & ut)
                    score = inter / max(1, min(len(t_tokens), len(ut)))
                    if score > best_score:
                        best_score = score
                        best_url = u
                if best_url and best_score >= 0.6:
                    item["published_url"] = best_url
                    if item.get("status", "pending") == "pending":
                        item["status"] = "published"
                    updated_total += 1
                    dirty_months.add(ym)
                    pfile = ROOT_DIR / str(item.get("data_file") or "")
                    if pfile.exists():
                        pdata = load_json(pfile, {})
                        if isinstance(pdata, dict) and pdata and not is_encrypted_obj(pdata):
                            pdata["published_url"] = best_url
                            if pdata.get("status", "pending") == "pending":
                                pdata["status"] = "published"
                            save_json(pfile, pdata)

    if updated_total > 0:
        now_iso = kst_now().isoformat(timespec="seconds")
        if use_monthly:
            save_month_posts_and_manifest({ym: month_buckets[ym] for ym in dirty_months}, now_iso)
        else:
            legacy_index["updated_at"] = now_iso
            save_json(INDEX_PATH, legacy_index)
    print(json.dumps({"updated": updated_total}, ensure_ascii=False))


def cmd_render_post_prompt(args: argparse.Namespace) -> None:
    settings = load_settings()
    blog_cfg = resolve_blog_config(settings, getattr(args, "blog", None))
    blog_id = blog_cfg["id"]
    lang = blog_cfg.get("lang", "ko")
    template = (ROOT_DIR / blog_cfg["post_prompt"]).read_text(encoding="utf-8")
    topic = load_json(Path(args.topic_json), {})
    now = kst_now()

    key_facts = "\n".join(f"- {item}" for item in topic.get("key_facts", []))
    sources = "\n".join(
        f"- {src.get('name', '')}: {src.get('url', '')}"
        for src in topic.get("official_sources", [])
    )
    related_posts_block = select_related_published_posts(blog_id, topic, limit=8)

    rendered = (
        template.replace("{{TODAY_DATE}}", now.strftime("%Y-%m-%d"))
        .replace("{{TODAY_YEAR}}", now.strftime("%Y"))
        .replace("{{TODAY_MONTH}}", str(now.month))
        .replace("{{REGION}}", topic.get("region", "US"))
        .replace("{{SOURCE_URL}}", topic.get("sourceUrl", ""))
        .replace("{{POLICY_NAME}}", topic.get("policy_name", ""))
        .replace("{{CATEGORY}}", topic.get("category", (blog_cfg.get("categories") or ["일반"])[0]))
        .replace("{{MAIN_KEYWORD}}", topic.get("main_keyword", ""))
        .replace("{{SUB_KEYWORDS}}", ", ".join(topic.get("sub_keywords", [])))
        .replace("{{TARGET_AUDIENCE}}", topic.get("target_audience", ""))
        .replace("{{KEY_FACTS}}", key_facts)
        .replace("{{OFFICIAL_SOURCES}}", sources)
        .replace("{{RELATED_PUBLISHED_POSTS}}", related_posts_block)
    )

    if args.retry_expand:
        if lang == "en":
            rendered += (
                "\n\n## [Revision Instruction]\n"
                "The previous draft was too short. Expand the Before vs After table commentary, "
                "eligibility edge cases, concrete calculation examples, step-by-step application guidance, and 5 FAQs so the plain text "
                "is at least 4,500 characters (1,200+ words) with concrete, verified official details.\n"
            )
        else:
            rendered += (
                "\n\n## [재작성 보강 지시]\n"
                "직전 초안의 순수 본문 분량이 4,000자 미만이었습니다. "
                "소득 기준별 실제 월급 계산 예시, 가구 유형별 시뮬레이션, "
                "자주 발생하는 신청 탈락 사례, 단계별 모바일 신청 방법, FAQ 5개 답변을 "
                "더욱 구체적이고 친절하게 보강하여 순수 본문 텍스트가 반드시 4,500자 이상 되도록 작성하세요.\n"
            )

    sys.stdout.write(rendered)


def unwrap_json_payload(raw_text: str) -> Any:
    """agy --output-format json 또는 마크다운 코드블록이 섞인 출력에서 실제 JSON을 추출합니다."""
    text = raw_text.strip()
    if not text:
        raise ValueError("빈 출력입니다.")

    def try_parse(s: str) -> Any:
        s = s.strip()
        if s.startswith("```"):
            s = re.sub(r"^```(?:json)?\s*", "", s)
            s = re.sub(r"\s*```$", "", s)
        return json.loads(s)

    try:
        parsed = try_parse(text)
    except json.JSONDecodeError:
        # 본문 중 가장 바깥쪽 JSON 객체 추출
        start = text.find("{")
        end = text.rfind("}")
        if start == -1 or end == -1 or end <= start:
            raise
        parsed = json.loads(text[start : end + 1])

    # agy CLI JSON envelope 처리 (result / response / text / output 등)
    if isinstance(parsed, dict):
        for key in ("result", "response", "text", "output", "content", "structured_output"):
            if key in parsed and key not in ("title", "topics", "html_body"):
                val = parsed[key]
                if isinstance(val, dict):
                    return val
                if isinstance(val, str) and val.strip():
                    try:
                        return unwrap_json_payload(val)
                    except Exception:
                        pass
    return parsed


def cmd_extract_json(args: argparse.Namespace) -> None:
    raw = Path(args.input).read_text(encoding="utf-8") if args.input else sys.stdin.read()
    data = unwrap_json_payload(raw)
    out = json.dumps(data, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).write_text(out + "\n", encoding="utf-8")
    else:
        sys.stdout.write(out + "\n")


EN_AI_CLICHE_PHRASES = [
    "in conclusion",
    "delve into",
    "navigating the landscape",
    "it is important to note that",
    "in this article, we explored",
]

EN_ADSENSE_VIOLATION_PHRASES = [
    "click the ad",
    "click the banner",
    "click on the ads",
    "support us by clicking",
]


def audit_en_post(post: dict[str, Any], html_with_ads: str, settings: dict[str, Any]) -> dict[str, Any]:
    plain_text = extract_plain_text(html_with_ads)
    plain_lower = plain_text.lower()
    words = re.findall(r"\b\w+\b", plain_text)
    word_count = len(words)
    char_total = len(plain_text)
    char_no_space = len(re.sub(r"\s+", "", plain_text))
    min_chars = int(settings.get("generation", {}).get("min_chars_total", 4000))

    h2_count = len(re.findall(r"<h2\b", html_with_ads, flags=re.IGNORECASE))
    has_tldr = bool(re.search(r"TL;DR", plain_text, flags=re.IGNORECASE))
    has_table = bool(re.search(r"<table\b", html_with_ads, flags=re.IGNORECASE))
    has_eligibility = bool(re.search(r"eligib|who qualifies|who is affected|industry.*impact|value-chain impact|stakeholders", plain_text, flags=re.IGNORECASE))
    has_dates = bool(re.search(r"key dates|how to apply|deadline|milestones|timeline|what to watch", plain_text, flags=re.IGNORECASE))
    has_last_updated = bool(re.search(r"last updated", plain_text, flags=re.IGNORECASE))

    ad_cfg = settings.get("adsense", {})
    display_slot = ad_cfg.get("display_slot", "9426228178")
    multiplex_slot = ad_cfg.get("multiplex_slot", "3998220215")
    display_count = html_with_ads.count(f'data-ad-slot="{display_slot}"')
    multiplex_count = html_with_ads.count(f'data-ad-slot="{multiplex_slot}"')

    cliches_found = [p for p in EN_AI_CLICHE_PHRASES if p in plain_lower]
    policy_flags = [p for p in EN_ADSENSE_VIOLATION_PHRASES if p in plain_lower]

    source_url = post.get("sourceUrl", "")
    has_source_url = bool(source_url.startswith("http"))
    ko_summary = post.get("koSummary") or {}
    has_ko_summary = bool(ko_summary.get("bullets"))

    title = post.get("title", "")
    tags = post.get("tags", [])

    meets_len = char_total >= min_chars and word_count >= 1000
    checks = [
        {
            "id": "length",
            "label": f"영문 본문 분량 ({min_chars:,}자 & 1,000단어 이상)",
            "passed": meets_len,
            "detail": f"{word_count:,} words · 공백 포함 {char_total:,}자",
            "weight": 20,
        },
        {
            "id": "structure",
            "label": "필수 구조 (TL;DR · Before/After 표 · 자격 · 신청일정)",
            "passed": has_tldr and has_table and has_eligibility and has_dates,
            "detail": f"TL;DR {'O' if has_tldr else 'X'} · 비교표 {'O' if has_table else 'X'} · 자격 {'O' if has_eligibility else 'X'} · 일정/신청 {'O' if has_dates else 'X'}",
            "weight": 20,
        },
        {
            "id": "adsense",
            "label": "구글 애드센스 코드 삽입 및 정책 준수",
            "passed": display_count >= 2 and multiplex_count == 1 and len(policy_flags) == 0,
            "detail": f"디스플레이 {display_count}개 · 멀티플렉스 {multiplex_count}개 · 정책 위반 {len(policy_flags)}건",
            "weight": 20,
        },
        {
            "id": "source",
            "label": "공식 1차 출처 URL & Last Updated 명시",
            "passed": has_source_url and has_last_updated,
            "detail": f"공식 URL {'포함' if has_source_url else '누락'} · Last Updated {'포함' if has_last_updated else '누락'}",
            "weight": 15,
        },
        {
            "id": "ko_summary",
            "label": "검수용 한글 요약(koSummary) 생성",
            "passed": has_ko_summary,
            "detail": f"한글 요약 {len(ko_summary.get('bullets', []))}줄 포함",
            "weight": 10,
        },
        {
            "id": "seo_meta",
            "label": "영문 SEO 제목·태그 및 자연스러운 문체",
            "passed": 25 <= len(title) <= 85 and len(tags) >= 8 and h2_count >= 4 and len(cliches_found) == 0,
            "detail": f"제목 {len(title)}자 · 태그 {len(tags)}개 · H2 {h2_count}개 · AI 상투어 {len(cliches_found)}건",
            "weight": 15,
        },
    ]

    score = sum(c["weight"] for c in checks if c["passed"])
    if not checks[0]["passed"] and char_total >= int(min_chars * 0.85):
        score += 10

    return {
        "seo_score": min(100, score),
        "word_count": word_count,
        "char_count_total": char_total,
        "char_count_no_space": char_no_space,
        "reading_minutes": max(1, round(word_count / 220)),
        "h2_count": h2_count,
        "has_table": has_table,
        "has_official_links": has_source_url,
        "ads_display_count": display_count,
        "ads_multiplex_count": multiplex_count,
        "cliches_found": cliches_found,
        "policy_flags": policy_flags,
        "meets_length_target": meets_len,
        "checks": checks,
    }


def cmd_process_post(args: argparse.Namespace) -> None:
    settings = load_settings()
    blog_cfg = resolve_blog_config(settings, getattr(args, "blog", None))
    blog_id = blog_cfg["id"]
    lang = blog_cfg.get("lang", "ko")
    raw_post = unwrap_json_payload(Path(args.post_json).read_text(encoding="utf-8"))
    topic = load_json(Path(args.topic_json), {}) if args.topic_json else {}

    now = kst_now()
    date_str = args.date or now.strftime("%Y-%m-%d")
    ym = month_of_date(date_str)
    slug_src = topic.get("slug") or raw_post.get("main_keyword") or raw_post.get("title", "post")
    slug = make_slug(slug_src)
    prefix = "" if blog_id == "smartinfo-desk" else f"{blog_id}-"
    post_id = args.post_id or f"{date_str}-{prefix}{slug}"

    if not args.overwrite and (
        (POSTS_DIR / ym / f"{post_id}.json").exists() or (POSTS_DIR / f"{post_id}.json").exists()
    ):
        suffix = now.strftime("%H%M%S")
        post_id = f"{post_id}-{suffix}"

    cleaned_tags: list[str] = []
    seen = set()
    for t in raw_post.get("tags", []):
        norm = str(t).strip().lstrip("#").strip()
        if norm and norm not in seen:
            seen.add(norm)
            cleaned_tags.append(norm)
    cleaned_tags = cleaned_tags[:10]

    html_with_ads = inject_adsense(raw_post["html_body"], settings)
    audit = audit_en_post(raw_post, html_with_ads, settings) if lang == "en" else audit_post(raw_post, html_with_ads, settings)
    html_b64 = base64.b64encode(html_with_ads.encode("utf-8")).decode("ascii")

    ko_summary = raw_post.get("koSummary") if lang == "en" else None
    summary_bullets = (ko_summary.get("bullets", [])[:5] if isinstance(ko_summary, dict) else []) or raw_post.get("summary_bullets", [])

    region_val = raw_post.get("region") or topic.get("region") or ("KR" if lang == "ko" else "GLOBAL")
    if str(region_val).strip().upper() == "KO":
        region_val = "KR"
    title_val = raw_post["title"].strip()
    alt_titles_val = [t.strip() for t in raw_post.get("alt_titles", []) if str(t).strip()]
    allow_shorts = bool(blog_cfg.get("enable_shorts", blog_id == "global-policy"))
    allow_threads = bool(blog_cfg.get("enable_threads", blog_id == "global-policy"))
    yt_shorts = raw_post.get("youtube_shorts") if (lang == "en" and allow_shorts) else None
    threads_post = raw_post.get("threads_post") if (lang == "en" and allow_threads) else None

    if lang == "en":
        region_patterns = {
            "US": r"\b(?:U\.?S\.?A?\.?|United States|American?)\b",
            "UK": r"\b(?:U\.?K\.?|United Kingdom|Britain|British|England|Scotland|Wales)\b",
            "DE": r"\b(?:Germany|German|Deutschland)\b",
            "CN": r"\b(?:China|Chinese|PRC)\b",
            "KR": r"\b(?:South Korea|Korea|Korean|ROK)\b",
            "EU": r"\b(?:EU|Europe|European|Germany|German|France|French|Netherlands|Dutch|Spain|Spanish|Italy|Italian|Ireland|Irish|Austria|Belgium|Poland|Sweden|Denmark|Portugal|Finland|Greece|Czech)\b",
        }
        region_label_map = {"US": "US", "UK": "UK", "EU": "EU", "DE": "Germany", "CN": "China", "KR": "South Korea"}
        region_flag_map = {"US": "🇺🇸", "UK": "🇬🇧", "EU": "🇪🇺", "DE": "🇩🇪", "CN": "🇨🇳", "KR": "🇰🇷"}

        def ensure_region_in_title(t: str, reg: str) -> str:
            pat = region_patterns.get(reg)
            lbl = region_label_map.get(reg, reg)
            if not t or not pat or re.search(pat, t, re.IGNORECASE):
                return t
            m_year = re.match(r"^((?:19|20)\d{2})\s+(.*)$", t)
            if m_year:
                return f"{m_year.group(1)} {lbl} {m_year.group(2)}"
            return f"{lbl} {t}"

        title_val = ensure_region_in_title(title_val, region_val)
        alt_titles_val = [ensure_region_in_title(t, region_val) for t in alt_titles_val]

        if isinstance(threads_post, dict) and threads_post.get("body"):
            body_txt = str(threads_post["body"]).strip()
            flag_emoji = ""
            if isinstance(yt_shorts, dict) and yt_shorts.get("flag"):
                flag_emoji = str(yt_shorts["flag"]).strip()
            if not flag_emoji:
                flag_emoji = region_flag_map.get(region_val, "")
            starts_with_flag = len(body_txt) >= 2 and (0x1F1E6 <= ord(body_txt[0]) <= 0x1F1FF) and (0x1F1E6 <= ord(body_txt[1]) <= 0x1F1FF)
            if flag_emoji and not starts_with_flag:
                threads_post = {**threads_post, "body": f"{flag_emoji} {body_txt}"}

    post_record = {
        "id": post_id,
        "blog": blog_id,
        "blog_title": blog_cfg.get("title", blog_id),
        "lang": lang,
        "region": region_val,
        "created_at": now.isoformat(timespec="seconds"),
        "date": date_str,
        "policy_name": topic.get("policy_name") or raw_post.get("main_keyword") or title_val,
        "category": raw_post.get("category") or topic.get("category") or (blog_cfg.get("categories") or ["일반"])[0],
        "title": title_val,
        "alt_titles": alt_titles_val,
        "meta_description": raw_post.get("meta_description", "").strip(),
        "main_keyword": raw_post.get("main_keyword", "").strip(),
        "sub_keywords": raw_post.get("sub_keywords", []),
        "tags": cleaned_tags,
        "tags_csv": ", ".join(cleaned_tags),
        "sourceUrl": raw_post.get("sourceUrl") or topic.get("sourceUrl") or "",
        "official_sources": raw_post.get("official_sources") or topic.get("official_sources", []),
        "summary_bullets": summary_bullets,
        "why_trending": topic.get("why_trending", ""),
        "target_audience": topic.get("target_audience", ""),
        "model": args.model or settings.get("generation", {}).get("agy_model") or "agy 기본 모델",
        "audit": audit,
        "html_b64": html_b64,
    }
    if ko_summary:
        post_record["koSummary"] = ko_summary
    if yt_shorts:
        post_record["youtube_shorts"] = yt_shorts
    if threads_post:
        post_record["threads_post"] = threads_post

    if args.check_only:
        print(json.dumps({"post_id": post_id, "blog": blog_id, "audit": audit}, ensure_ascii=False, indent=2))
        if not audit["meets_length_target"]:
            sys.exit(2)
        return

    month_file = MONTHS_DIR / f"{ym}.json"
    month_data = load_json(month_file, {"month": ym, "updated_at": "", "total_posts": 0, "posts": []})
    if is_encrypted_obj(month_data):
        month_data = {"month": ym, "updated_at": "", "total_posts": 0, "posts": []}
    month_posts = list(month_data.get("posts", []))
    existing_entry = next((p for p in month_posts if p.get("id") == post_id), None)
    preserved_status = existing_entry.get("status", "pending") if existing_entry else "pending"
    preserved_url = existing_entry.get("published_url", "") if existing_entry else ""
    post_record["status"] = preserved_status
    if preserved_url:
        post_record["published_url"] = preserved_url

    post_rel_path = f"data/posts/{ym}/{post_id}.json"
    save_json(POSTS_DIR / ym / f"{post_id}.json", post_record)

    index_entry = {
        "id": post_id,
        "status": preserved_status,
        "published_url": preserved_url,
        "blog": blog_id,
        "blog_title": blog_cfg.get("title", blog_id),
        "lang": lang,
        "region": post_record["region"],
        "created_at": post_record["created_at"],
        "date": post_record["date"],
        "policy_name": post_record["policy_name"],
        "category": post_record["category"],
        "title": post_record["title"],
        "main_keyword": post_record["main_keyword"],
        "tags": post_record["tags"],
        "sourceUrl": post_record["sourceUrl"],
        "summary_bullets": summary_bullets[:3],
        "word_count": audit.get("word_count", 0),
        "char_count_total": audit["char_count_total"],
        "char_count_no_space": audit["char_count_no_space"],
        "reading_minutes": audit["reading_minutes"],
        "seo_score": audit["seo_score"],
        "meets_length_target": audit["meets_length_target"],
        "ads_display_count": audit.get("ads_display_count", 0),
        "ads_multiplex_count": audit.get("ads_multiplex_count", 0),
        "has_shorts": bool(yt_shorts),
        "data_file": post_rel_path,
    }
    month_posts = [p for p in month_posts if p.get("id") != post_id]
    month_posts.insert(0, index_entry)
    save_month_posts_and_manifest({ym: month_posts}, now.isoformat(timespec="seconds"))

    history = load_json(HISTORY_PATH, {"updated_at": "", "topics": []})
    hist_list = [h for h in history.get("topics", []) if h.get("post_id") != post_id]
    hist_list.insert(
        0,
        {
            "post_id": post_id,
            "blog": blog_id,
            "lang": lang,
            "date": date_str,
            "policy_name": post_record["policy_name"],
            "main_keyword": post_record["main_keyword"],
            "category": post_record["category"],
        },
    )
    save_json(
        HISTORY_PATH,
        {
            "updated_at": now.isoformat(timespec="seconds"),
            "topics": hist_list[:400],
        },
    )

    print(
        json.dumps(
            {
                "post_id": post_id,
                "blog": blog_id,
                "char_count_total": audit["char_count_total"],
                "word_count": audit.get("word_count", 0),
                "seo_score": audit["seo_score"],
                "meets_length_target": audit["meets_length_target"],
            },
            ensure_ascii=False,
        )
    )


def cmd_record_run(args: argparse.Namespace) -> None:
    now = kst_now()
    post_ids = [p.strip() for p in (args.post_ids or "").split(",") if p.strip()]

    # 생성된 글 통계 집계 (월별 폴더 및 레거시 경로 모두 지원)
    chars_list = []
    scores_list = []
    for pid in post_ids:
        pfile = find_post_file(pid)
        p = load_json(pfile, None) if pfile else None
        if isinstance(p, dict) and not is_encrypted_obj(p) and "audit" in p:
            chars_list.append(p["audit"].get("char_count_total", 0))
            scores_list.append(p["audit"].get("seo_score", 0))

    def load_usage_arg(raw_arg: str) -> Any:
        if not raw_arg:
            return None
        upath = Path(raw_arg)
        if upath.exists():
            return load_json(upath, None)
        try:
            return json.loads(raw_arg)
        except Exception:
            return None

    token_usage = load_usage_arg(args.usage_json)
    topic_token_usage = load_usage_arg(args.topic_usage_json)
    post_token_usage = load_usage_arg(args.post_usage_json)

    run_entry = {
        "run_id": args.run_id or now.strftime("run-%Y%m%d-%H%M%S"),
        "blog": getattr(args, "blog", "ko") or "ko",
        "started_at": args.started_at or now.isoformat(timespec="seconds"),
        "finished_at": now.isoformat(timespec="seconds"),
        "duration_sec": int(args.duration_sec or 0),
        "trigger": args.trigger or "cron",
        "status": args.status,
        "requested_count": int(args.requested_count or 0),
        "generated_count": len(post_ids),
        "post_ids": post_ids,
        "avg_chars": round(sum(chars_list) / len(chars_list)) if chars_list else 0,
        "avg_seo_score": round(sum(scores_list) / len(scores_list)) if scores_list else 0,
        "token_usage": token_usage,
        "topic_token_usage": topic_token_usage,
        "post_token_usage": post_token_usage,
        "model": args.model or "agy 기본 모델",
        "topic_model": args.topic_model or "",
        "post_model": args.post_model or "",
        "host": args.host or os.uname().nodename,
        "message": args.message or "",
    }

    ym = month_of_run_berlin(run_entry)
    shard_path = RUNS_DIR / f"{ym}.json"
    shard_data = load_json(shard_path, {"month": ym, "updated_at": "", "runs": []})
    if is_encrypted_obj(shard_data):
        shard_data = {"month": ym, "updated_at": "", "runs": []}
    runs = [r for r in shard_data.get("runs", []) if r.get("run_id") != run_entry["run_id"]]
    runs.insert(0, run_entry)
    save_month_runs_and_manifest({ym: runs}, now.isoformat(timespec="seconds"))


def cmd_migrate_monthly(args: argparse.Namespace) -> None:
    """기존 단일 DB(posts-index.json, runs.json, data/posts/*.json)를 월별 샤드 구조로 마이그레이션합니다."""
    now_iso = kst_now().isoformat(timespec="seconds")

    # 암호화 상태 사전 검사
    for check_p in (INDEX_PATH, RUNS_PATH):
        if check_p.exists() and is_encrypted_obj(load_json(check_p, {})):
            print(f"오류: {check_p.name}이 암호화되어 있습니다. 먼저 vault.py decrypt-all을 실행하세요.", file=sys.stderr)
            sys.exit(1)

    posts_by_month: dict[str, list[dict[str, Any]]] = {}
    moved_post_files = 0

    if INDEX_PATH.exists():
        index_data = load_json(INDEX_PATH, {"posts": []})
        all_posts = index_data.get("posts", [])
    else:
        all_posts = load_decrypted_month_posts()

    seen_ids: set[str] = set()
    for entry in all_posts:
        pid = entry.get("id")
        if not pid or pid in seen_ids:
            continue
        seen_ids.add(pid)
        ym = month_of_date(entry.get("date"), entry.get("created_at"))
        old_rel = str(entry.get("data_file") or f"data/posts/{pid}.json")
        old_path = ROOT_DIR / old_rel
        new_rel = f"data/posts/{ym}/{pid}.json"
        new_path = POSTS_DIR / ym / f"{pid}.json"
        if old_path.exists() and old_path.resolve() != new_path.resolve():
            new_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(old_path), str(new_path))
            moved_post_files += 1
        elif not new_path.exists():
            legacy_flat = POSTS_DIR / f"{pid}.json"
            if legacy_flat.exists():
                new_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(legacy_flat), str(new_path))
                moved_post_files += 1
        entry["data_file"] = new_rel
        posts_by_month.setdefault(ym, []).append(entry)

    # 인덱스에 없던 잔여 flat data/posts/*.json 정리
    if POSTS_DIR.exists():
        for flat_file in list(POSTS_DIR.glob("*.json")):
            obj = load_json(flat_file, {})
            ym = month_of_date(obj.get("date") if isinstance(obj, dict) else None, flat_file.stem)
            dest = POSTS_DIR / ym / flat_file.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(flat_file), str(dest))
            moved_post_files += 1

    posts_manifest = save_month_posts_and_manifest(posts_by_month, now_iso)
    if INDEX_PATH.exists():
        INDEX_PATH.unlink()

    runs_by_month: dict[str, list[dict[str, Any]]] = {}
    if RUNS_PATH.exists():
        runs_data = load_json(RUNS_PATH, {"runs": []})
        for r in runs_data.get("runs", []):
            ym = month_of_run_berlin(r)
            runs_by_month.setdefault(ym, []).append(r)
        runs_manifest = save_month_runs_and_manifest(runs_by_month, now_iso)
        RUNS_PATH.unlink()
    elif RUNS_DIR.exists():
        runs_manifest = save_month_runs_and_manifest({}, now_iso)
    else:
        runs_manifest = save_month_runs_and_manifest({}, now_iso)

    print(
        json.dumps(
            {
                "migrated_posts": posts_manifest["total_posts"],
                "post_months": [m["month"] for m in posts_manifest["months"]],
                "moved_post_files": moved_post_files,
                "migrated_runs": runs_manifest["total_runs"],
                "run_months": [m["month"] for m in runs_manifest["months"]],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


def cmd_sum_usage(args: argparse.Namespace) -> None:
    totals = {
        "input_tokens": 0,
        "output_tokens": 0,
        "thinking_tokens": 0,
        "cache_read_tokens": 0,
        "total_tokens": 0,
    }
    for fpath in args.files:
        p = Path(fpath)
        if not p.exists():
            continue
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        usage = data.get("usage") if isinstance(data, dict) else None
        if not isinstance(usage, dict):
            continue
        for k in totals:
            val = usage.get(k)
            if isinstance(val, (int, float)):
                totals[k] += int(val)

    if totals["total_tokens"] == 0:
        totals["total_tokens"] = (
            totals["input_tokens"] + totals["output_tokens"] + totals["thinking_tokens"]
        )
    out = json.dumps(totals, ensure_ascii=False)
    if args.output:
        Path(args.output).write_text(out + "\n", encoding="utf-8")
    else:
        sys.stdout.write(out + "\n")


def cmd_record_usage(args: argparse.Namespace) -> None:
    now = kst_now()
    raw_text = Path(args.input).read_text(encoding="utf-8") if args.input else sys.stdin.read()
    parsed = unwrap_json_payload(raw_text)
    cmd_data = parsed.get("command", {}).get("data", {}) if isinstance(parsed, dict) else {}
    groups_raw = cmd_data.get("groups", [])

    groups = []
    for g in groups_raw:
        buckets = []
        for b in g.get("buckets", []):
            frac = b.get("remaining_fraction")
            pct = round(float(frac) * 100, 1) if frac is not None else None
            buckets.append(
                {
                    "id": b.get("id", ""),
                    "name": b.get("name", ""),
                    "window": b.get("window", ""),
                    "remaining_pct": pct,
                    "reset_time": b.get("reset_time", ""),
                }
            )
        groups.append(
            {
                "name": g.get("name", ""),
                "description": g.get("description", ""),
                "buckets": buckets,
            }
        )

    payload = {
        "updated_at": now.isoformat(timespec="seconds"),
        "host": args.host or os.uname().nodename,
        "status": parsed.get("status", "SUCCESS") if isinstance(parsed, dict) else "SUCCESS",
        "groups": groups,
    }
    save_json(USAGE_PATH, payload)
    print(json.dumps({"updated_at": payload["updated_at"], "groups": len(groups)}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="티스토리 복지 정책 자동화 후처리 도구")
    sub = parser.add_subparsers(dest="command", required=True)

    p_tp = sub.add_parser("render-topic-prompt")
    p_tp.add_argument("--count", type=int, default=None)
    p_tp.add_argument("--blog", default="smartinfo-desk")
    p_tp.set_defaults(func=cmd_render_topic_prompt)

    p_pp = sub.add_parser("render-post-prompt")
    p_pp.add_argument("--topic-json", required=True)
    p_pp.add_argument("--blog", default="smartinfo-desk")
    p_pp.add_argument("--retry-expand", action="store_true")
    p_pp.set_defaults(func=cmd_render_post_prompt)

    p_ej = sub.add_parser("extract-json")
    p_ej.add_argument("--input", default="")
    p_ej.add_argument("--output", default="")
    p_ej.set_defaults(func=cmd_extract_json)

    p_proc = sub.add_parser("process-post")
    p_proc.add_argument("--post-json", required=True)
    p_proc.add_argument("--topic-json", default="")
    p_proc.add_argument("--blog", default="smartinfo-desk")
    p_proc.add_argument("--date", default="")
    p_proc.add_argument("--post-id", default="")
    p_proc.add_argument("--model", default="")
    p_proc.add_argument("--overwrite", action="store_true")
    p_proc.add_argument("--check-only", action="store_true")
    p_proc.set_defaults(func=cmd_process_post)

    p_run = sub.add_parser("record-run")
    p_run.add_argument("--run-id", default="")
    p_run.add_argument("--blog", default="smartinfo-desk")
    p_run.add_argument("--started-at", default="")
    p_run.add_argument("--duration-sec", type=int, default=0)
    p_run.add_argument("--trigger", default="cron")
    p_run.add_argument("--status", choices=["success", "partial", "failed"], required=True)
    p_run.add_argument("--requested-count", type=int, default=3)
    p_run.add_argument("--post-ids", default="")
    p_run.add_argument("--model", default="")
    p_run.add_argument("--topic-model", default="")
    p_run.add_argument("--post-model", default="")
    p_run.add_argument("--host", default="")
    p_run.add_argument("--message", default="")
    p_run.add_argument("--usage-json", default="")
    p_run.add_argument("--topic-usage-json", default="")
    p_run.add_argument("--post-usage-json", default="")
    p_run.set_defaults(func=cmd_record_run)

    p_sum = sub.add_parser("sum-usage")
    p_sum.add_argument("--output", default="")
    p_sum.add_argument("files", nargs="*")
    p_sum.set_defaults(func=cmd_sum_usage)

    p_usage = sub.add_parser("record-usage")
    p_usage.add_argument("--input", default="")
    p_usage.add_argument("--host", default="")
    p_usage.set_defaults(func=cmd_record_usage)

    p_sm = sub.add_parser("sync-sitemaps")
    p_sm.set_defaults(func=cmd_sync_sitemaps)

    p_mm = sub.add_parser("migrate-monthly")
    p_mm.set_defaults(func=cmd_migrate_monthly)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
