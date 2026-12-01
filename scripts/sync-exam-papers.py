"""Refresh the offline paper directory from the publisher's documented JSON API."""
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import sleep
from urllib.parse import urlsplit

import requests

API = "https://gwy.gkzhenti.cn/api/json"
REGIONS = "国考 联考 北京 天津 河北 山西 内蒙古 辽宁 吉林 黑龙江 上海 江苏 浙江 安徽 福建 江西 山东 河南 湖北 湖南 广东 广西 海南 重庆 四川 贵州 云南 西藏 陕西 甘肃 青海 宁夏 新疆 深圳 广州".split()
SUBJECTS = ["行测", "申论", "公务员面试"]
DEST = Path(__file__).resolve().parents[1] / "resources" / "civil-service" / "papers.json"


def fetch_group(pair):
    region, subject = pair
    response = requests.get(API, params={"cls": subject, "province": region}, timeout=20)
    response.raise_for_status()
    entries = response.json()
    if not isinstance(entries, list):
        raise ValueError(f"Unexpected directory response for {region}/{subject}")
    papers = {}
    for entry in entries:
        address = urlsplit(entry["No"])
        match = re.fullmatch(r"/paper/([\w-]+)", address.path, re.ASCII)
        if address.hostname != "gwy.gkzhenti.cn" or not match or not entry["Title"].strip():
            raise ValueError(f"Invalid paper in {region}/{subject}")
        key = match[1]
        papers[key] = [key, entry["Title"].strip(), entry.get("Source") or ""]
    return region, subject, list(papers.values())


def main():
    groups = {region: {} for region in REGIONS}
    for region in REGIONS:
        for subject in SUBJECTS:
            _, _, papers = fetch_group((region, subject))
            groups[region][subject] = papers
            sleep(2)
    if any(not groups["国考"][subject] for subject in SUBJECTS):
        raise ValueError("Incomplete national directory")
    date = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
    DEST.parent.mkdir(parents=True, exist_ok=True)
    # Only replace a complete index, including when two refreshes overlap.
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=DEST.parent, delete=False) as out:
        json.dump({"asOf": date, "groups": groups}, out, ensure_ascii=False, separators=(",", ":"))
        out.write("\n")
    Path(out.name).replace(DEST)
    print(f"{date}: {sum(len(rows) for group in groups.values() for rows in group.values())} paper listings")


if __name__ == "__main__":
    main()
