#!/usr/bin/env python3
"""
Google AdSense v2 · GA4 Data API · Search Console 통합 수집 및 자동 분석 엔진
- 외부 패키지 없이 Python 3 표준 라이브러리만으로 동작합니다.
- 실제 설정된 소스(AdSense / GA4 / GSC)만 조회하며, 미설정 소스는 configured=false로 기록합니다.
- Ubuntu 서버 Cron(scripts/run-analytics.sh)에서 실행되어 data/analytics.json을 생성합니다.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT_DIR / "config" / "settings.json"
DATA_DIR = ROOT_DIR / "data"
INDEX_PATH = DATA_DIR / "posts-index.json"
POSTS_MANIFEST_PATH = DATA_DIR / "posts-manifest.json"
ANALYTICS_PATH = DATA_DIR / "analytics.json"

KST = dt.timezone(dt.timedelta(hours=9))
OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
OAUTH_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
DEFAULT_REDIRECT_URI = "http://localhost:8085"
SCOPES = [
    "https://www.googleapis.com/auth/adsense.readonly",
    "https://www.googleapis.com/auth/analytics.readonly",
    "https://www.googleapis.com/auth/webmasters.readonly",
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


def http_json(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
    form_data: dict[str, str] | None = None,
    timeout: int = 25,
) -> dict[str, Any]:
    req_headers = dict(headers or {})
    data_bytes = None
    if form_data is not None:
        data_bytes = urllib.parse.urlencode(form_data).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
    elif body is not None:
        data_bytes = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")

    req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as e:
        err_body = ""
        try:
            err_body = e.read().decode("utf-8", errors="replace")[:400]
        except Exception:
            pass
        raise RuntimeError(f"HTTP {e.code} {url}: {err_body}") from e


def get_access_token(client_id: str, client_secret: str, refresh_token: str) -> str:
    resp = http_json(
        OAUTH_TOKEN_URL,
        method="POST",
        form_data={
            "client_id": client_id,
            "client_secret": client_secret,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
        },
    )
    token = resp.get("access_token")
    if not token:
        raise RuntimeError(f"access_token 발급 실패: {resp}")
    return token


def env_key_for_blog(prefix: str, blog_id: str) -> str:
    norm = "".join(ch if ch.isalnum() else "_" for ch in blog_id.upper())
    return f"{prefix}_{norm}"


def extract_domain(url: str) -> str:
    parsed = urllib.parse.urlparse(url or "")
    return (parsed.netloc or "").lower().lstrip("www.")


def safe_float(val: Any, default: float = 0.0) -> float:
    try:
        return float(val)
    except Exception:
        return default


def safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(round(float(val)))
    except Exception:
        return default


def fmt_date(d: dt.date) -> str:
    return d.strftime("%Y-%m-%d")


def pct_delta(curr: float, prev: float) -> float | None:
    if prev <= 0:
        return None
    return round(((curr - prev) / prev) * 100.0, 1)


# ==============================================================================
# 1. Google AdSense Management API v2
# ==============================================================================
def fetch_adsense(
    token: str,
    settings: dict[str, Any],
    blogs: list[dict[str, Any]],
    start_date: dt.date,
    end_date: dt.date,
) -> dict[str, Any]:
    enabled_env = os.environ.get("GOOGLE_ADSENSE_ENABLED", "").strip().lower()
    if enabled_env in ("0", "false", "no", "off"):
        return {"configured": False, "status": "unconfigured"}

    headers = {"Authorization": f"Bearer {token}"}
    account = (
        os.environ.get("GOOGLE_ADSENSE_ACCOUNT", "").strip()
        or str(settings.get("analytics", {}).get("adsense_account") or "").strip()
    )

    if not account:
        # OAuth 연결 시 AdSense 계정 자동 탐색
        accts = http_json("https://adsense.googleapis.com/v2/accounts", headers=headers)
        items = accts.get("accounts") or []
        if not items:
            return {"configured": False, "status": "unconfigured", "note": "연결된 AdSense 계정이 없습니다."}
        account = items[0].get("name", "")

    if not account.startswith("accounts/"):
        clean_pub = account.replace("ca-", "")
        account = f"accounts/{clean_pub}"

    domain_to_blog = {}
    for b in blogs:
        dom = extract_domain(b.get("url", ""))
        if dom:
            domain_to_blog[dom] = b["id"]
        for extra_dom in b.get("extra_domains", []) or []:
            ed = str(extra_dom).lower().lstrip("www.")
            if ed:
                domain_to_blog[ed] = b["id"]

    params = [
        ("dateRange", "CUSTOM"),
        ("startDate.year", str(start_date.year)),
        ("startDate.month", str(start_date.month)),
        ("startDate.day", str(start_date.day)),
        ("endDate.year", str(end_date.year)),
        ("endDate.month", str(end_date.month)),
        ("endDate.day", str(end_date.day)),
        ("dimensions", "DATE"),
        ("dimensions", "DOMAIN_NAME"),
        ("metrics", "ESTIMATED_EARNINGS"),
        ("metrics", "PAGE_VIEWS"),
        ("metrics", "IMPRESSIONS"),
        ("metrics", "CLICKS"),
        ("metrics", "PAGE_VIEWS_RPM"),
        ("metrics", "IMPRESSIONS_CTR"),
        ("metrics", "COST_PER_CLICK"),
    ]
    qs = urllib.parse.urlencode(params)
    url = f"https://adsense.googleapis.com/v2/{account}/reports:generate?{qs}"
    report = http_json(url, headers=headers)

    currency = "USD"
    for h in report.get("headers", []):
        if h.get("currencyCode"):
            currency = h["currencyCode"]
            break

    daily_total_map: dict[str, dict[str, Any]] = {}
    by_blog_daily: dict[str, dict[str, dict[str, Any]]] = {b["id"]: {} for b in blogs}

    for row in report.get("rows", []) or []:
        cells = [c.get("value", "") for c in row.get("cells", [])]
        if len(cells) < 9:
            continue
        date_str = cells[0]
        dom = cells[1].lower().lstrip("www.")
        earnings = safe_float(cells[2])
        page_views = safe_int(cells[3])
        impressions = safe_int(cells[4])
        clicks = safe_int(cells[5])

        # 전체 일별 합산
        tot = daily_total_map.setdefault(
            date_str,
            {"date": date_str, "earnings": 0.0, "page_views": 0, "impressions": 0, "clicks": 0},
        )
        tot["earnings"] += earnings
        tot["page_views"] += page_views
        tot["impressions"] += impressions
        tot["clicks"] += clicks

        blog_id = domain_to_blog.get(dom)
        if blog_id:
            bd = by_blog_daily[blog_id].setdefault(
                date_str,
                {"date": date_str, "earnings": 0.0, "page_views": 0, "impressions": 0, "clicks": 0},
            )
            bd["earnings"] += earnings
            bd["page_views"] += page_views
            bd["impressions"] += impressions
            bd["clicks"] += clicks

    def finalize_daily(dmap: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for k in sorted(dmap.keys()):
            r = dmap[k]
            e = round(r["earnings"], 4)
            pv = r["page_views"]
            imp = r["impressions"]
            clk = r["clicks"]
            rpm = round((e / pv) * 1000.0, 2) if pv > 0 else 0.0
            ctr = round((clk / imp) * 100.0, 2) if imp > 0 else 0.0
            cpc = round((e / clk), 3) if clk > 0 else 0.0
            out.append(
                {
                    "date": k,
                    "earnings": round(e, 2),
                    "page_views": pv,
                    "impressions": imp,
                    "clicks": clk,
                    "rpm": rpm,
                    "ctr": ctr,
                    "cpc": cpc,
                }
            )
        return out

    def summarize_rows(rows: list[dict[str, Any]]) -> dict[str, Any]:
        e = round(sum(r["earnings"] for r in rows), 2)
        pv = sum(r["page_views"] for r in rows)
        imp = sum(r["impressions"] for r in rows)
        clk = sum(r["clicks"] for r in rows)
        return {
            "earnings": e,
            "page_views": pv,
            "impressions": imp,
            "clicks": clk,
            "rpm": round((e / pv) * 1000.0, 2) if pv > 0 else 0.0,
            "ctr": round((clk / imp) * 100.0, 2) if imp > 0 else 0.0,
            "cpc": round((e / clk), 3) if clk > 0 else 0.0,
        }

    daily_all = finalize_daily(daily_total_map)
    by_blog = {}
    for b in blogs:
        bid = b["id"]
        b_daily = finalize_daily(by_blog_daily[bid])
        by_blog[bid] = {
            "domain": extract_domain(b.get("url", "")),
            "totals_30d": summarize_rows(b_daily),
            "daily": b_daily,
        }

    return {
        "configured": True,
        "status": "ok",
        "account": account,
        "currency": currency,
        "totals_30d": summarize_rows(daily_all),
        "daily": daily_all,
        "by_blog": by_blog,
    }


# ==============================================================================
# 2. Google Analytics 4 (GA4 Data API v1beta)
# ==============================================================================
def fetch_ga4(
    token: str,
    settings: dict[str, Any],
    blogs: list[dict[str, Any]],
    start_date: dt.date,
    end_date: dt.date,
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {token}"}
    blog_props: dict[str, str] = {}
    analytics_cfg = settings.get("analytics", {})
    ga4_cfg_map = analytics_cfg.get("ga4_properties", {}) or {}

    for b in blogs:
        bid = b["id"]
        prop_id = (
            os.environ.get(env_key_for_blog("GA4_PROPERTY", bid), "").strip()
            or str(b.get("ga4_property_id") or "").strip()
            or str(ga4_cfg_map.get(bid) or "").strip()
        )
        if prop_id:
            blog_props[bid] = prop_id.replace("properties/", "")

    if not blog_props:
        return {"configured": False, "status": "unconfigured"}

    by_blog: dict[str, Any] = {}
    daily_all_map: dict[str, dict[str, Any]] = {}
    channels_all_map: dict[str, dict[str, Any]] = {}
    top_pages_all: list[dict[str, Any]] = []
    errors: list[str] = []

    date_range = [{"startDate": fmt_date(start_date), "endDate": fmt_date(end_date)}]

    for bid, prop_id in blog_props.items():
        endpoint = f"https://analyticsdata.googleapis.com/v1beta/properties/{prop_id}:runReport"
        try:
            # 1) 일별 추이
            r_daily = http_json(
                endpoint,
                method="POST",
                headers=headers,
                body={
                    "dateRanges": date_range,
                    "dimensions": [{"name": "date"}],
                    "metrics": [
                        {"name": "activeUsers"},
                        {"name": "sessions"},
                        {"name": "screenPageViews"},
                        {"name": "averageSessionDuration"},
                        {"name": "engagedSessions"},
                    ],
                    "orderBys": [{"dimension": {"dimensionName": "date"}}],
                },
            )
            b_daily = []
            for row in r_daily.get("rows", []) or []:
                raw_d = row["dimensionValues"][0]["value"]
                d_str = f"{raw_d[:4]}-{raw_d[4:6]}-{raw_d[6:8]}" if len(raw_d) == 8 else raw_d
                mv = row["metricValues"]
                users = safe_int(mv[0]["value"])
                sess = safe_int(mv[1]["value"])
                pvs = safe_int(mv[2]["value"])
                avg_dur = round(safe_float(mv[3]["value"]), 1)
                eng = safe_int(mv[4]["value"])
                b_daily.append(
                    {
                        "date": d_str,
                        "users": users,
                        "sessions": sess,
                        "page_views": pvs,
                        "avg_duration_sec": avg_dur,
                        "engaged_sessions": eng,
                    }
                )
                agg = daily_all_map.setdefault(
                    d_str,
                    {"date": d_str, "users": 0, "sessions": 0, "page_views": 0, "dur_weighted": 0.0, "engaged_sessions": 0},
                )
                agg["users"] += users
                agg["sessions"] += sess
                agg["page_views"] += pvs
                agg["dur_weighted"] += avg_dur * max(1, sess)
                agg["engaged_sessions"] += eng

            # 2) 유입 채널
            r_ch = http_json(
                endpoint,
                method="POST",
                headers=headers,
                body={
                    "dateRanges": date_range,
                    "dimensions": [{"name": "sessionDefaultChannelGroup"}],
                    "metrics": [{"name": "sessions"}, {"name": "activeUsers"}],
                    "orderBys": [{"metric": {"metricName": "sessions"}, "desc": True}],
                    "limit": 8,
                },
            )
            b_channels = []
            for row in r_ch.get("rows", []) or []:
                ch = row["dimensionValues"][0]["value"] or "Other"
                sess = safe_int(row["metricValues"][0]["value"])
                users = safe_int(row["metricValues"][1]["value"])
                b_channels.append({"channel": ch, "sessions": sess, "users": users})
                ca = channels_all_map.setdefault(ch, {"channel": ch, "sessions": 0, "users": 0})
                ca["sessions"] += sess
                ca["users"] += users

            # 3) 인기 글 TOP 12
            r_pages = http_json(
                endpoint,
                method="POST",
                headers=headers,
                body={
                    "dateRanges": date_range,
                    "dimensions": [{"name": "pagePath"}, {"name": "pageTitle"}],
                    "metrics": [
                        {"name": "screenPageViews"},
                        {"name": "activeUsers"},
                        {"name": "averageSessionDuration"},
                    ],
                    "orderBys": [{"metric": {"metricName": "screenPageViews"}, "desc": True}],
                    "limit": 12,
                },
            )
            b_pages = []
            for row in r_pages.get("rows", []) or []:
                path = row["dimensionValues"][0]["value"]
                title = row["dimensionValues"][1]["value"]
                pvs = safe_int(row["metricValues"][0]["value"])
                users = safe_int(row["metricValues"][1]["value"])
                dur = round(safe_float(row["metricValues"][2]["value"]), 1)
                item = {
                    "blog": bid,
                    "path": path,
                    "title": title,
                    "page_views": pvs,
                    "users": users,
                    "avg_duration_sec": dur,
                }
                b_pages.append(item)
                top_pages_all.append(item)

            tot_sess = sum(r["sessions"] for r in b_daily)
            tot_users = sum(r["users"] for r in b_daily)
            tot_pvs = sum(r["page_views"] for r in b_daily)
            tot_eng = sum(r["engaged_sessions"] for r in b_daily)
            w_dur = sum(r["avg_duration_sec"] * max(1, r["sessions"]) for r in b_daily)

            by_blog[bid] = {
                "property_id": prop_id,
                "totals_30d": {
                    "users": tot_users,
                    "sessions": tot_sess,
                    "page_views": tot_pvs,
                    "avg_duration_sec": round(w_dur / max(1, tot_sess), 1),
                    "engagement_rate": round((tot_eng / tot_sess) * 100.0, 1) if tot_sess > 0 else 0.0,
                },
                "daily": b_daily,
                "channels": b_channels,
                "top_pages": b_pages,
            }
        except Exception as e:
            msg = str(e)
            if "403" in msg and len(prop_id) >= 10:
                msg = f"HTTP 403 (입력값 {prop_id}은 11자리 스트림 ID로 보입니다. GA4 '관리 → 속성 설정 → 속성 세부정보'의 9자리 속성 ID를 입력하세요)"
            errors.append(f"{bid}: {msg}")

    daily_all = []
    for k in sorted(daily_all_map.keys()):
        r = daily_all_map[k]
        sess = r["sessions"]
        daily_all.append(
            {
                "date": k,
                "users": r["users"],
                "sessions": sess,
                "page_views": r["page_views"],
                "avg_duration_sec": round(r["dur_weighted"] / max(1, sess), 1),
                "engaged_sessions": r["engaged_sessions"],
            }
        )

    tot_sess = sum(r["sessions"] for r in daily_all)
    tot_eng = sum(r["engaged_sessions"] for r in daily_all)
    w_dur = sum(r["avg_duration_sec"] * max(1, r["sessions"]) for r in daily_all)
    top_pages_all.sort(key=lambda x: x["page_views"], reverse=True)
    channels_all = sorted(channels_all_map.values(), key=lambda x: x["sessions"], reverse=True)

    return {
        "configured": True,
        "status": "ok" if by_blog else "error",
        "errors": errors,
        "totals_30d": {
            "users": sum(r["users"] for r in daily_all),
            "sessions": tot_sess,
            "page_views": sum(r["page_views"] for r in daily_all),
            "avg_duration_sec": round(w_dur / max(1, tot_sess), 1),
            "engagement_rate": round((tot_eng / tot_sess) * 100.0, 1) if tot_sess > 0 else 0.0,
        },
        "daily": daily_all,
        "channels": channels_all,
        "top_pages": top_pages_all[:15],
        "by_blog": by_blog,
    }


# ==============================================================================
# 3. Google Search Console API v1
# ==============================================================================
def fetch_gsc(
    token: str,
    settings: dict[str, Any],
    blogs: list[dict[str, Any]],
    start_date: dt.date,
    end_date: dt.date,
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {token}"}
    blog_sites: dict[str, tuple[str, str | None]] = {}
    analytics_cfg = settings.get("analytics", {})
    gsc_cfg_map = analytics_cfg.get("gsc_sites", {}) or {}
    gsc_auto = os.environ.get("GOOGLE_GSC_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")

    # 계정에 실제 등록·인증된 Search Console 사이트 목록 조회 (자동 매칭용)
    verified_sites: list[str] = []
    try:
        sites_resp = http_json("https://www.googleapis.com/webmasters/v3/sites", headers=headers)
        verified_sites = [
            s.get("siteUrl", "")
            for s in (sites_resp.get("siteEntry") or [])
            if s.get("siteUrl") and s.get("permissionLevel") != "siteUnverifiedUser"
        ]
    except Exception:
        verified_sites = []

    def resolve_verified_site(configured_site: str, blog_url: str) -> tuple[str, str | None]:
        """설정값 또는 도메인으로 실제 인증된 GSC 사이트와 선택적 페이지 필터를 결정합니다."""
        dom = extract_domain(blog_url)
        if configured_site and (not verified_sites or configured_site in verified_sites):
            return configured_site, None
        if dom and verified_sites:
            for cand in (f"https://{dom}/", f"http://{dom}/", f"sc-domain:{dom}"):
                if cand in verified_sites:
                    return cand, None
            # 루트 도메인 속성(예: sc-domain:yocto.co.kr)이 인증된 경우 서브도메인 필터 적용
            parts = dom.split(".")
            for i in range(1, len(parts) - 1):
                root_dom = ".".join(parts[i:])
                sc_root = f"sc-domain:{root_dom}"
                if sc_root in verified_sites:
                    return sc_root, dom
        return configured_site, None

    for b in blogs:
        bid = b["id"]
        site = (
            os.environ.get(env_key_for_blog("GSC_SITE", bid), "").strip()
            or str(b.get("gsc_site_url") or "").strip()
            or str(gsc_cfg_map.get(bid) or "").strip()
        )
        if not site and gsc_auto and b.get("url"):
            site = b["url"]
        if site:
            resolved, page_filter = resolve_verified_site(site, b.get("url", ""))
            if resolved:
                blog_sites[bid] = (resolved, page_filter)

    if not blog_sites:
        return {"configured": False, "status": "unconfigured"}

    by_blog: dict[str, Any] = {}
    daily_all_map: dict[str, dict[str, Any]] = {}
    top_queries_all: list[dict[str, Any]] = []
    opportunities_all: list[dict[str, Any]] = []
    errors: list[str] = []

    for bid, (site_url, page_filter) in blog_sites.items():
        enc_site = urllib.parse.quote(site_url, safe="")
        endpoint = f"https://www.googleapis.com/webmasters/v3/sites/{enc_site}/searchAnalytics/query"
        base_filter = (
            [{"filters": [{"dimension": "page", "operator": "contains", "expression": page_filter}]}]
            if page_filter
            else None
        )

        def qbody(dims: list[str], limit: int) -> dict[str, Any]:
            b_obj: dict[str, Any] = {
                "startDate": fmt_date(start_date),
                "endDate": fmt_date(end_date),
                "dimensions": dims,
                "rowLimit": limit,
            }
            if base_filter:
                b_obj["dimensionFilterGroups"] = base_filter
            return b_obj

        try:
            # 1) 일별 추이
            r_daily = http_json(endpoint, method="POST", headers=headers, body=qbody(["date"], 60))
            b_daily = []
            for row in r_daily.get("rows", []) or []:
                d_str = row["keys"][0]
                clk = safe_int(row.get("clicks"))
                imp = safe_int(row.get("impressions"))
                ctr = round(safe_float(row.get("ctr")) * 100.0, 2)
                pos = round(safe_float(row.get("position")), 1)
                b_daily.append({"date": d_str, "clicks": clk, "impressions": imp, "ctr": ctr, "position": pos})
                agg = daily_all_map.setdefault(
                    d_str,
                    {"date": d_str, "clicks": 0, "impressions": 0, "pos_weighted": 0.0},
                )
                agg["clicks"] += clk
                agg["impressions"] += imp
                agg["pos_weighted"] += pos * max(1, imp)

            # 2) 상위 검색어 + SEO 개선 기회 키워드
            r_q = http_json(endpoint, method="POST", headers=headers, body=qbody(["query"], 60))
            b_queries = []
            b_opps = []
            for row in r_q.get("rows", []) or []:
                q_txt = row["keys"][0]
                clk = safe_int(row.get("clicks"))
                imp = safe_int(row.get("impressions"))
                ctr = round(safe_float(row.get("ctr")) * 100.0, 2)
                pos = round(safe_float(row.get("position")), 1)
                item = {"blog": bid, "query": q_txt, "clicks": clk, "impressions": imp, "ctr": ctr, "position": pos}
                b_queries.append(item)
                # 2페이지 경계(4.5~20위) 또는 고노출 저CTR 기회 발굴
                if (imp >= 40 and 4.5 <= pos <= 20.0) or (imp >= 100 and ctr < 3.0):
                    b_opps.append(item)

            b_queries.sort(key=lambda x: (x["clicks"], x["impressions"]), reverse=True)
            b_opps.sort(key=lambda x: x["impressions"], reverse=True)
            top_queries_all.extend(b_queries[:15])
            opportunities_all.extend(b_opps[:10])

            # 3) 상위 페이지
            r_p = http_json(endpoint, method="POST", headers=headers, body=qbody(["page"], 15))
            b_pages = []
            for row in r_p.get("rows", []) or []:
                b_pages.append(
                    {
                        "blog": bid,
                        "url": row["keys"][0],
                        "clicks": safe_int(row.get("clicks")),
                        "impressions": safe_int(row.get("impressions")),
                        "ctr": round(safe_float(row.get("ctr")) * 100.0, 2),
                        "position": round(safe_float(row.get("position")), 1),
                    }
                )

            tot_clk = sum(r["clicks"] for r in b_daily)
            tot_imp = sum(r["impressions"] for r in b_daily)
            w_pos = sum(r["position"] * max(1, r["impressions"]) for r in b_daily)

            by_blog[bid] = {
                "site_url": site_url,
                "totals_30d": {
                    "clicks": tot_clk,
                    "impressions": tot_imp,
                    "ctr": round((tot_clk / tot_imp) * 100.0, 2) if tot_imp > 0 else 0.0,
                    "position": round(w_pos / max(1, tot_imp), 1) if tot_imp > 0 else 0.0,
                },
                "daily": b_daily,
                "top_queries": b_queries[:20],
                "opportunities": b_opps[:10],
                "top_pages": b_pages,
            }
        except Exception as e:
            msg = str(e)
            if "403" in msg and len(prop_id) >= 10:
                msg = f"HTTP 403 (입력값 {prop_id}은 11자리 스트림 ID로 보입니다. GA4 '관리 → 속성 설정 → 속성 세부정보'의 9자리 속성 ID를 입력하세요)"
            errors.append(f"{bid}: {msg}")

    daily_all = []
    for k in sorted(daily_all_map.keys()):
        r = daily_all_map[k]
        imp = r["impressions"]
        clk = r["clicks"]
        daily_all.append(
            {
                "date": k,
                "clicks": clk,
                "impressions": imp,
                "ctr": round((clk / imp) * 100.0, 2) if imp > 0 else 0.0,
                "position": round(r["pos_weighted"] / max(1, imp), 1) if imp > 0 else 0.0,
            }
        )

    tot_clk = sum(r["clicks"] for r in daily_all)
    tot_imp = sum(r["impressions"] for r in daily_all)
    w_pos = sum(r["position"] * max(1, r["impressions"]) for r in daily_all)
    top_queries_all.sort(key=lambda x: (x["clicks"], x["impressions"]), reverse=True)
    opportunities_all.sort(key=lambda x: x["impressions"], reverse=True)

    return {
        "configured": True,
        "status": "ok" if by_blog else "error",
        "errors": errors,
        "totals_30d": {
            "clicks": tot_clk,
            "impressions": tot_imp,
            "ctr": round((tot_clk / tot_imp) * 100.0, 2) if tot_imp > 0 else 0.0,
            "position": round(w_pos / max(1, tot_imp), 1) if tot_imp > 0 else 0.0,
        },
        "daily": daily_all,
        "top_queries": top_queries_all[:20],
        "opportunities": opportunities_all[:12],
        "by_blog": by_blog,
    }


# ==============================================================================
# 4. 데이터 기반 자동 분석 · 인사이트 엔진
# ==============================================================================
def build_insights(
    adsense: dict[str, Any],
    ga4: dict[str, Any],
    gsc: dict[str, Any],
    blogs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    insights: list[dict[str, Any]] = []
    blog_titles = {b["id"]: b.get("title", b["id"]) for b in blogs}

    # DB 발행 편수 집계 (월별 매니페스트 우선, 레거시 posts-index.json 폴백)
    pub_counts: dict[str, int] = {}
    manifest = load_json(POSTS_MANIFEST_PATH, None)
    if isinstance(manifest, dict) and isinstance(manifest.get("by_blog"), dict):
        for bid, cnt in manifest["by_blog"].items():
            pub_counts[bid] = int(cnt)
    else:
        index_data = load_json(INDEX_PATH, {"posts": []})
        for p in index_data.get("posts", []):
            if p.get("status") == "skipped":
                continue
            raw_b = p.get("blog") or ("global-policy" if p.get("lang") == "en" else "smartinfo-desk")
            bid = {"ko": "smartinfo-desk", "en": "global-policy"}.get(raw_b, raw_b)
            pub_counts[bid] = pub_counts.get(bid, 0) + 1

    # A. AdSense 수익 분석
    if adsense.get("configured") and adsense.get("status") == "ok":
        cur = adsense.get("currency", "USD")
        daily = adsense.get("daily", [])
        if len(daily) >= 14:
            last7 = sum(r["earnings"] for r in daily[-7:])
            prev7 = sum(r["earnings"] for r in daily[-14:-7])
            delta = pct_delta(last7, prev7)
            if delta is not None:
                insights.append(
                    {
                        "source": "adsense",
                        "level": "positive" if delta >= 10 else ("warning" if delta <= -15 else "info"),
                        "title": f"최근 7일 애드센스 수익 {'상승' if delta >= 0 else '하락'} 추세 ({delta:+.1f}%)",
                        "metric": f"{last7:,.2f} {cur} (직전 7일 {prev7:,.2f} {cur})",
                        "action": "상승 블로그의 주제·국가 패턴을 유지하고, 하락 시 신규 발행 글의 검색 유입·광고 노출 위치를 점검하세요.",
                    }
                )

        by_b = adsense.get("by_blog", {})
        ranked_rpm = [
            (bid, d["totals_30d"]["rpm"], d["totals_30d"]["earnings"], d["totals_30d"]["page_views"])
            for bid, d in by_b.items()
            if d["totals_30d"]["page_views"] >= 50
        ]
        if len(ranked_rpm) >= 2:
            ranked_rpm.sort(key=lambda x: x[1], reverse=True)
            top_b, top_rpm, top_e, _ = ranked_rpm[0]
            low_b, low_rpm, _, _ = ranked_rpm[-1]
            insights.append(
                {
                    "source": "adsense",
                    "level": "opportunity",
                    "title": f"RPM 최고 효율 블로그: {blog_titles.get(top_b, top_b)} ({top_rpm:.2f} {cur})",
                    "metric": f"최저 {blog_titles.get(low_b, low_b)} ({low_rpm:.2f} {cur}) 대비 {top_rpm / max(0.01, low_rpm):.1f}배",
                    "action": f"{blog_titles.get(top_b, top_b)}의 고단가(금융·세금·정책/자동차) 키워드 비중을 유지하고, 저RPM 블로그는 상단 디스플레이 광고 배치와 체류시간 개선에 집중하세요.",
                }
            )

    # B. GA4 방문자 분석
    if ga4.get("configured") and ga4.get("status") == "ok":
        daily = ga4.get("daily", [])
        if len(daily) >= 14:
            u_last7 = sum(r["users"] for r in daily[-7:])
            u_prev7 = sum(r["users"] for r in daily[-14:-7])
            delta = pct_delta(u_last7, u_prev7)
            if delta is not None:
                insights.append(
                    {
                        "source": "ga4",
                        "level": "positive" if delta >= 10 else ("warning" if delta <= -15 else "info"),
                        "title": f"최근 7일 순방문자 {'증가' if delta >= 0 else '감소'} ({delta:+.1f}%)",
                        "metric": f"{u_last7:,}명 (직전 7일 {u_prev7:,}명)",
                        "action": "유입이 급증한 인기 글 상단에 관련 발행 글 내부 링크를 보강해 페이지당 세션수를 늘려 보세요.",
                    }
                )
        channels = ga4.get("channels", [])
        tot_sess = sum(c["sessions"] for c in channels)
        if tot_sess > 0:
            org = sum(c["sessions"] for c in channels if "organic" in c["channel"].lower())
            org_pct = round((org / tot_sess) * 100.0, 1)
            insights.append(
                {
                    "source": "ga4",
                    "level": "positive" if org_pct >= 55 else "opportunity",
                    "title": f"자연 검색(Organic Search) 유입 비중 {org_pct}%",
                    "metric": f"검색 세션 {org:,} / 전체 {tot_sess:,}",
                    "action": "검색 비중이 높을수록 장기 애드센스 수익이 안정적입니다. 50% 미만이라면 제목 앞쪽 핵심 키워드 배치와 내부 링크를 강화하세요.",
                }
            )

    # C. Search Console SEO 기회 분석
    if gsc.get("configured") and gsc.get("status") == "ok":
        opps = gsc.get("opportunities", [])
        if opps:
            top_opp = opps[0]
            insights.append(
                {
                    "source": "gsc",
                    "level": "opportunity",
                    "title": f"구글 1페이지 진입 직전 키워드 {len(opps)}건 발견",
                    "metric": f"대표: \"{top_opp['query']}\" (노출 {top_opp['impressions']:,} · 평균 {top_opp['position']}위 · CTR {top_opp['ctr']}%)",
                    "action": "평균 순위 5~15위 키워드는 제목에 연도·핵심 숫자를 보강하고 관련 글 내부 링크 2~3개만 추가해도 클릭수가 크게 증가합니다.",
                }
            )

    # D. 교차 분석 (AdSense × DB 발행 편수 / GA4 EPMV)
    if adsense.get("configured") and adsense.get("status") == "ok":
        cur = adsense.get("currency", "USD")
        per_post = []
        for bid, d in (adsense.get("by_blog") or {}).items():
            cnt = pub_counts.get(bid, 0)
            earn = d["totals_30d"]["earnings"]
            if cnt > 0 and earn > 0:
                per_post.append((bid, earn / cnt, earn, cnt))
        if per_post:
            per_post.sort(key=lambda x: x[1], reverse=True)
            best_b, epp, earn, cnt = per_post[0]
            insights.append(
                {
                    "source": "cross",
                    "level": "info",
                    "title": f"발행 글 1편당 30일 기대 수익 최고: {blog_titles.get(best_b, best_b)}",
                    "metric": f"편당 {epp:.2f} {cur} (30일 {earn:.2f} {cur} / {cnt}편)",
                    "action": "글 1편당 수익이 높은 블로그의 일일 발행 비중이나 핵심 카테고리 집중도를 우선적으로 확대하세요.",
                }
            )

    return insights


# ==============================================================================
# CLI 명령어
# ==============================================================================
def cmd_auth_url(args: argparse.Namespace) -> None:
    client_id = args.client_id or os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    if not client_id:
        print("오류: --client-id 또는 GOOGLE_CLIENT_ID 환경변수를 지정하세요.", file=sys.stderr)
        sys.exit(1)
    qs = urllib.parse.urlencode(
        {
            "client_id": client_id,
            "redirect_uri": DEFAULT_REDIRECT_URI,
            "response_type": "code",
            "scope": " ".join(SCOPES),
            "access_type": "offline",
            "prompt": "consent",
        }
    )
    print("\n=== 아래 URL을 브라우저에서 열고 Google 계정으로 승인하세요 ===")
    print(f"{OAUTH_AUTH_URL}?{qs}\n")
    print("승인 후 브라우저 주소창이 http://localhost:8085/?code=XXXX... 로 이동합니다.")
    print("(페이지 연결 불가 화면이 떠도 정상입니다. 주소창의 code= 뒤 값만 복사하세요.)")
    print("그 다음 아래 명령을 실행하세요:")
    print("  python3 scripts/fetch_analytics.py exchange-code --code '복사한_CODE값'\n")


def cmd_exchange_code(args: argparse.Namespace) -> None:
    client_id = args.client_id or os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = args.client_secret or os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        print("오류: GOOGLE_CLIENT_ID 와 GOOGLE_CLIENT_SECRET 이 필요합니다.", file=sys.stderr)
        sys.exit(1)
    resp = http_json(
        OAUTH_TOKEN_URL,
        method="POST",
        form_data={
            "code": args.code.strip(),
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": DEFAULT_REDIRECT_URI,
            "grant_type": "authorization_code",
        },
    )
    rt = resp.get("refresh_token")
    if not rt:
        print(f"오류: refresh_token을 받지 못했습니다: {resp}", file=sys.stderr)
        sys.exit(1)
    print("\n✓ Refresh Token 발급 성공! 아래 한 줄을 서버 ~/.tistory-automation.env에 추가하세요:\n")
    print(f"export GOOGLE_REFRESH_TOKEN='{rt}'\n")


def cmd_fetch(args: argparse.Namespace) -> None:
    settings = load_settings = load_json(CONFIG_PATH, {})
    blogs = settings.get("blogs", [])
    now = dt.datetime.now(KST)
    end_date = now.date()
    start_date = end_date - dt.timedelta(days=29)

    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("GOOGLE_REFRESH_TOKEN", "").strip()

    if not (client_id and client_secret and refresh_token):
        payload = {
            "updated_at": now.isoformat(timespec="seconds"),
            "period": {"start": fmt_date(start_date), "end": fmt_date(end_date), "days": 30},
            "configured_sources": [],
            "adsense": {"configured": False, "status": "unconfigured"},
            "ga4": {"configured": False, "status": "unconfigured"},
            "gsc": {"configured": False, "status": "unconfigured"},
            "insights": [],
        }
        save_json(ANALYTICS_PATH, payload)
        print(json.dumps({"updated_at": payload["updated_at"], "configured_sources": []}, ensure_ascii=False))
        return

    token = get_access_token(client_id, client_secret, refresh_token)

    try:
        adsense = fetch_adsense(token, settings, blogs, start_date, end_date)
    except Exception as e:
        adsense = {"configured": True, "status": "error", "error": str(e)}

    try:
        ga4 = fetch_ga4(token, settings, blogs, start_date, end_date)
    except Exception as e:
        ga4 = {"configured": True, "status": "error", "error": str(e)}

    try:
        # GSC는 보통 2일 지연되므로 end_date-2 ~ 30일 범위 조회
        gsc_end = end_date - dt.timedelta(days=2)
        gsc_start = gsc_end - dt.timedelta(days=29)
        gsc = fetch_gsc(token, settings, blogs, gsc_start, gsc_end)
    except Exception as e:
        gsc = {"configured": True, "status": "error", "error": str(e)}

    configured_sources = [
        name
        for name, block in (("adsense", adsense), ("ga4", ga4), ("gsc", gsc))
        if block.get("configured")
    ]
    insights = build_insights(adsense, ga4, gsc, blogs)

    payload = {
        "updated_at": now.isoformat(timespec="seconds"),
        "period": {"start": fmt_date(start_date), "end": fmt_date(end_date), "days": 30},
        "configured_sources": configured_sources,
        "adsense": adsense,
        "ga4": ga4,
        "gsc": gsc,
        "insights": insights,
    }
    save_json(ANALYTICS_PATH, payload)
    print(
        json.dumps(
            {
                "updated_at": payload["updated_at"],
                "configured_sources": configured_sources,
                "insights_count": len(insights),
            },
            ensure_ascii=False,
        )
    )


def cmd_inspect(args: argparse.Namespace) -> None:
    client_id = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()
    refresh_token = os.environ.get("GOOGLE_REFRESH_TOKEN", "").strip()
    if not (client_id and client_secret and refresh_token):
        print("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN 이 필요합니다.", file=sys.stderr)
        sys.exit(1)
    token = get_access_token(client_id, client_secret, refresh_token)
    headers = {"Authorization": f"Bearer {token}"}
    out: dict[str, Any] = {}
    try:
        accts = http_json("https://adsense.googleapis.com/v2/accounts", headers=headers)
        out["adsense_accounts"] = [a.get("name") for a in (accts.get("accounts") or [])]
    except Exception as e:
        out["adsense_error"] = str(e)
    try:
        sites = http_json("https://www.googleapis.com/webmasters/v3/sites", headers=headers)
        out["gsc_sites"] = sites.get("siteEntry") or []
    except Exception as e:
        out["gsc_error"] = str(e)
    print(json.dumps(out, ensure_ascii=False, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description="Google AdSense · GA4 · Search Console 통합 수집기")
    sub = parser.add_subparsers(dest="command", required=True)

    p_auth = sub.add_parser("auth-url", help="OAuth 2.0 동의 URL 생성")
    p_auth.add_argument("--client-id", default="")
    p_auth.set_defaults(func=cmd_auth_url)

    p_ex = sub.add_parser("exchange-code", help="인증 코드를 Refresh Token으로 교환")
    p_ex.add_argument("--code", required=True)
    p_ex.add_argument("--client-id", default="")
    p_ex.add_argument("--client-secret", default="")
    p_ex.set_defaults(func=cmd_exchange_code)

    p_fetch = sub.add_parser("fetch", help="설정된 Google API 데이터 수집 및 분석")
    p_fetch.set_defaults(func=cmd_fetch)

    p_insp = sub.add_parser("inspect", help="연결된 AdSense 계정 및 Search Console 사이트 목록 확인")
    p_insp.set_defaults(func=cmd_inspect)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
