"""Write the homepage's GitHub activity data to a JSON file.

Usage: GITHUB_TOKEN=... python github_activity.py <login> <output.json>

Only public activity is written: searches use `is:public`, and comments on
private repositories are dropped. Any API error stops the script, so a failed
run leaves the last good data in place.
"""
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API = "https://api.github.com"
ROWS = 6

QUERY = """
query($login: String!) {
  user(login: $login) {
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
    issueComments(last: 50) {
      nodes {
        url createdAt
        issue { title }
        repository { nameWithOwner isPrivate }
      }
    }
  }
}
"""
LEVELS = ["NONE", "FIRST_QUARTILE", "SECOND_QUARTILE", "THIRD_QUARTILE", "FOURTH_QUARTILE"]


def request(path, body=None):
    req = urllib.request.Request(
        API + path,
        data=json.dumps(body).encode() if body else None,
        headers={
            "Authorization": "Bearer " + os.environ["GITHUB_TOKEN"],
            "Accept": "application/vnd.github+json",
            "User-Agent": "github-activity",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def search(kind, query, sort, count):
    params = urllib.parse.urlencode({"q": query, "sort": sort, "order": "desc", "per_page": count})
    return request(f"/search/{kind}?{params}")


def issue_row(item):
    merged = (item.get("pull_request") or {}).get("merged_at")
    return {
        "title": item["title"],
        "url": item["html_url"],
        "repo": item["repository_url"].split("/repos/")[1],
        "date": item["created_at"],
        "state": "merged" if merged else item["state"],
    }


def main(login, output):
    result = request("/graphql", {"query": QUERY, "variables": {"login": login}})
    if result.get("errors"):
        sys.exit(f"GraphQL error: {result['errors']}")
    user = result["data"]["user"]
    calendar = user["contributionsCollection"]["contributionCalendar"]

    base = f"author:{login} is:public"
    prs = search("issues", f"{base} is:pr", "created", ROWS)
    issues = search("issues", f"{base} is:issue is:open", "created", ROWS)
    # Merge commits only repeat the pull requests, so leave them out.
    commits = search("commits", f"{base} merge:false", "author-date", ROWS)

    comments = [
        {
            "title": c["issue"]["title"],
            "url": c["url"],
            "repo": c["repository"]["nameWithOwner"],
            "date": c["createdAt"],
        }
        for c in reversed(user["issueComments"]["nodes"])
        if not c["repository"]["isPrivate"]
    ]

    data = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "calendar": {
            "total": calendar["totalContributions"],
            "weeks": [
                [
                    [d["date"], d["contributionCount"], LEVELS.index(d["contributionLevel"])]
                    for d in week["contributionDays"]
                ]
                for week in calendar["weeks"]
            ],
        },
        "prs": {"total": prs["total_count"], "items": [issue_row(i) for i in prs["items"]]},
        "commits": {
            "total": commits["total_count"],
            "items": [
                {
                    "title": c["commit"]["message"].split("\n")[0],
                    "url": c["html_url"],
                    "repo": c["repository"]["full_name"],
                    "date": c["commit"]["author"]["date"],
                }
                for c in commits["items"]
            ],
        },
        "issues": {"total": issues["total_count"], "items": [issue_row(i) for i in issues["items"]]},
        "comments": {"items": comments[:ROWS]},
    }
    with open(output, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
