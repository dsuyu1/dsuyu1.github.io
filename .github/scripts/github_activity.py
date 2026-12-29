"""Write the homepage's GitHub activity data to a JSON file.

Usage: GITHUB_TOKEN=... GITHUB_OWN="..." python github_activity.py <login> <output.json>

Lists put other people's projects first, then fill up with repositories owned
by the accounts in GITHUB_OWN.

Only public activity is written: searches use `is:public`, and comments on
private repositories are dropped. Any API error stops the script, so a failed
run leaves the last good data in place.
"""
import json
import os
import sys
import urllib.parse
import urllib.request
from collections import Counter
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
MERGED_QUERY = """
query($search: String!, $after: String) {
  search(query: $search, type: ISSUE, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        repository {
          nameWithOwner isFork
          owner {
            login avatarUrl(size: 64)
            ... on Organization { name }
            ... on User { name }
          }
        }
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


def others_first(kind, query, sort, own, row):
    """The newest rows from other people's repos, then the user's own."""
    everything = search(kind, query, sort, ROWS)
    others = search(kind, query + "".join(f" -user:{o}" for o in own), sort, ROWS)
    rows = [row(i) for i in others["items"]]
    seen = {r["url"] for r in rows}
    rows += [r for r in map(row, everything["items"]) if r["url"] not in seen]
    return {"total": everything["total_count"], "items": rows[:ROWS]}


def commit_row(item):
    return {
        "title": item["commit"]["message"].split("\n")[0],
        "url": item["html_url"],
        "repo": item["repository"]["full_name"],
        "date": item["commit"]["author"]["date"],
    }


def issue_row(item):
    merged = (item.get("pull_request") or {}).get("merged_at")
    return {
        "title": item["title"],
        "url": item["html_url"],
        "repo": item["repository_url"].split("/repos/")[1],
        "date": item["created_at"],
        "state": "merged" if merged else item["state"],
    }


def graphql(query, **variables):
    result = request("/graphql", {"query": query, "variables": variables})
    if result.get("errors"):
        sys.exit(f"GraphQL error: {result['errors']}")
    return result["data"]


def merged_projects(login, own):
    """Accounts that merged the user's pull requests, most merged first.

    Forks are left out, since those are personal copies.
    """
    query = f"author:{login} is:pr is:merged is:public" + "".join(f" -user:{o}" for o in own)
    owners = {}
    after = None
    while True:
        page = graphql(MERGED_QUERY, search=query, after=after)["search"]
        for pr in page["nodes"]:
            repo = pr["repository"]
            if repo["isFork"]:
                continue
            owner = repo["owner"]
            entry = owners.setdefault(
                owner["login"],
                {
                    "name": owner.get("name") or owner["login"],
                    "avatar": owner["avatarUrl"],
                    "repos": Counter(),
                },
            )
            entry["repos"][repo["nameWithOwner"]] += 1
        if not page["pageInfo"]["hasNextPage"]:
            break
        after = page["pageInfo"]["endCursor"]
    projects = [
        {
            "name": e["name"],
            "avatar": e["avatar"],
            "repo": e["repos"].most_common(1)[0][0],
            "merged": sum(e["repos"].values()),
        }
        for e in owners.values()
    ]
    return sorted(projects, key=lambda p: -p["merged"])


def main(login, output):
    own = os.environ.get("GITHUB_OWN", login).lower().split()
    user = graphql(QUERY, login=login)["user"]
    calendar = user["contributionsCollection"]["contributionCalendar"]

    base = f"author:{login} is:public"
    prs = others_first("issues", f"{base} is:pr", "created", own, issue_row)
    issues = others_first("issues", f"{base} is:issue is:open", "created", own, issue_row)
    # Merge commits only repeat the pull requests, so leave them out.
    commits = others_first("commits", f"{base} merge:false", "author-date", own, commit_row)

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
    # A stable sort, so each group stays newest first.
    comments.sort(key=lambda c: c["repo"].split("/")[0].lower() in own)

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
        "projects": merged_projects(login, own),
        "prs": prs,
        "commits": commits,
        "issues": issues,
        "comments": {"items": comments[:ROWS]},
    }
    with open(output, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
