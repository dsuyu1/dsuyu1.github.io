// Fills in the homepage's GitHub section and keeps it live.
//
// The lists come straight from GitHub's public API, checked every minute while
// the page is visible. The heatmap needs a signed-in API, so it comes from the
// JSON that .github/workflows/github-activity.yml publishes. That JSON also
// fills the lists first, and covers visitors who hit GitHub's rate limit.
//
// Other people's projects come first in every list, then the user's own fill
// any rows left over.
//
// If nothing can be loaded, the section stays as a heading and a profile link.
(function () {
  var root = document.getElementById("github-activity");
  if (!root) return;

  var user = root.querySelector(".gh-head a").textContent.slice(1);
  var q = "?q=author%3A" + user;
  var more = {
    prs: "https://github.com/search" + q + "&type=pullrequests",
    commits: "https://github.com/search" + q + "&type=commits&s=author-date&o=desc",
    issues: "https://github.com/search" + q + "+is%3Aopen&type=issues",
    comments: "https://github.com/search?q=commenter%3A" + user + "&type=issues",
  };

  var API = "https://api.github.com/";
  var ROWS = 6;
  var OWN = root.dataset.own.toLowerCase().split(" ");
  var POLL_MS = 60 * 1000;
  var lists = {};
  var current = "prs";
  var lastCheck = 0;

  // GitHub's own icons (Octicons, MIT license).
  var ICONS = {
    "pr-open": "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
    "pr-merged": "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z",
    "pr-closed": "M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z",
    "issue-open": "M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z",
  };

  function stateIcon(state) {
    var path = ICONS[(current === "issues" ? "issue-" : "pr-") + state];
    if (!path) return null;
    var label = state.charAt(0).toUpperCase() + state.slice(1);
    var wrap = el("span", "gh-state");
    wrap.dataset.state = state;
    wrap.title = label;
    wrap.setAttribute("role", "img");
    wrap.setAttribute("aria-label", label);
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    var shape = document.createElementNS(ns, "path");
    shape.setAttribute("d", path);
    svg.appendChild(shape);
    wrap.appendChild(svg);
    return wrap;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function day(iso, options) {
    return new Date(iso).toLocaleDateString("en-US", options);
  }

  function drawHeatmap(calendar) {
    var grid = root.querySelector(".gh-grid");
    var months = root.querySelector(".gh-months");
    grid.textContent = "";
    months.textContent = "";
    var weeks = calendar.weeks;

    function monthOf(column) {
      return weeks[column] ? weeks[column][0][0].slice(0, 7) : null;
    }

    weeks.forEach(function (week, column) {
      // Label a month at its first week, if it has room for the label.
      var starts = column === 0 || monthOf(column) !== monthOf(column - 1);
      if (starts && monthOf(column + 2) === monthOf(column)) {
        var label = el("span", "", day(week[0][0], { month: "short", timeZone: "UTC" }));
        label.style.gridColumn = column + 1;
        months.appendChild(label);
      }

      week.forEach(function (d) {
        var cell = el("span", "gh-day");
        cell.dataset.level = d[2];
        cell.style.gridColumn = column + 1;
        cell.style.gridRow = new Date(d[0]).getUTCDay() + 1;
        cell.title =
          d[1] + (d[1] === 1 ? " contribution on " : " contributions on ") +
          day(d[0], { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
        grid.appendChild(cell);
      });
    });

    var total = calendar.total.toLocaleString("en-US") + " contributions in the last year";
    grid.setAttribute("aria-label", total);
    root.querySelector(".gh-total").textContent = total;
  }

  function drawList() {
    var list = root.querySelector(".gh-list");
    list.textContent = "";
    var items = (lists[current] || { items: [] }).items;
    items.forEach(function (item) {
      var link = el("a");
      link.href = item.url;
      var icon = item.state && stateIcon(item.state);
      if (icon) {
        link.className = "has-state";
        link.appendChild(icon);
      }
      link.appendChild(el("span", "gh-item-title", item.title));
      link.appendChild(
        el("span", "gh-item-meta", [
          item.repo,
          day(item.date, { month: "short", day: "numeric" }),
        ].join(" · "))
      );
      var row = el("li");
      row.appendChild(link);
      list.appendChild(row);
    });
    if (!items.length) list.appendChild(el("li", "gh-empty", "Nothing here right now."));
    root.querySelector(".gh-more a").href = more[current];
  }

  // Only redraws when something changed, so a refresh never drops keyboard
  // focus from a link.
  function setList(name, data) {
    if (JSON.stringify(data) === JSON.stringify(lists[name])) return;
    lists[name] = data;
    if (name === current) drawList();
    root.querySelector(".gh-lists").hidden = false;
  }

  function setCount(name, total) {
    if (total == null) return;
    root.querySelector('[data-tab="' + name + '"] .gh-count').textContent =
      total.toLocaleString("en-US");
  }

  function getJSON(url) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status + " from " + url);
      return res.json();
    });
  }

  function search(kind, query, sort) {
    return getJSON(
      API + "search/" + kind + "?q=" +
      encodeURIComponent("author:" + user + " is:public " + query) +
      "&sort=" + sort + "&order=desc&per_page=" + ROWS
    );
  }

  function issueRow(i) {
    return {
      title: i.title,
      url: i.html_url,
      repo: i.repository_url.split("/repos/")[1],
      date: i.created_at,
      state: i.pull_request && i.pull_request.merged_at ? "merged" : i.state,
    };
  }

  function commitRow(c) {
    return {
      title: c.commit.message.split("\n")[0],
      url: c.html_url,
      repo: c.repository.full_name,
      date: c.commit.author.date,
    };
  }

  function unique(items) {
    var seen = {};
    return items.filter(function (item) {
      return seen[item.url] ? false : (seen[item.url] = true);
    });
  }

  // The second search only runs when other people's projects don't fill the
  // list, which keeps visitors well inside GitHub's 10 searches a minute.
  function loadList(name, kind, query, sort, row) {
    var notOwn = OWN.map(function (o) { return " -user:" + o; }).join("");
    return search(kind, query + notOwn, sort).then(function (others) {
      var items = others.items.map(row);
      if (items.length >= ROWS) return setList(name, { items: items });
      return search(kind, query, sort).then(function (all) {
        setCount(name, all.total_count);
        setList(name, { items: unique(items.concat(all.items.map(row))).slice(0, ROWS) });
      });
    });
  }

  function isOwn(item) {
    return OWN.indexOf(item.repo.split("/")[0].toLowerCase()) !== -1;
  }

  // Accounts that have merged the user's pull requests, with their logos.
  function drawProjects(projects) {
    var list = root.querySelector(".gh-projects ul");
    list.textContent = "";
    projects.forEach(function (project) {
      var link = el("a");
      link.href =
        "https://github.com/" + project.repo + "/pulls?q=" +
        encodeURIComponent("is:pr is:merged author:" + user);
      link.title =
        project.merged + " merged pull request" + (project.merged === 1 ? "" : "s");
      var logo = el("img");
      logo.src = project.avatar;
      logo.alt = "";
      logo.width = logo.height = 24;
      link.appendChild(logo);
      link.appendChild(el("span", "", project.name));
      var item = el("li");
      item.appendChild(link);
      list.appendChild(item);
    });
    root.querySelector(".gh-projects").hidden = !projects.length;
  }

  function loadPublished() {
    return getJSON(root.dataset.src).then(function (data) {
      drawHeatmap(data.calendar);
      drawProjects(data.projects || []);
      var chart = root.querySelector(".gh-chart");
      if (chart.hidden) {
        chart.hidden = false;
        // On narrow screens the heatmap scrolls; start at the latest weeks.
        var scroll = root.querySelector(".gh-scroll");
        scroll.scrollLeft = scroll.scrollWidth;
      }
      // Never replace live rows with this older copy.
      Object.keys(more).forEach(function (name) {
        setCount(name, data[name].total);
        if (!lists[name]) setList(name, { items: data[name].items });
      });
    });
  }

  function loadLive() {
    return Promise.all([
      loadList("prs", "issues", "is:pr", "created", issueRow),
      loadList("issues", "issues", "is:issue is:open", "created", issueRow),
      loadList("commits", "commits", "merge:false", "author-date", commitRow),
      getJSON(API + "users/" + user + "/events/public?per_page=100").then(function (events) {
        var fresh = events
          .filter(function (e) {
            return e.type === "IssueCommentEvent" && e.payload.action === "created";
          })
          .map(function (e) {
            return {
              title: e.payload.issue.title,
              url: e.payload.comment.html_url,
              repo: e.repo.name,
              date: e.payload.comment.created_at,
            };
          });
        // Events only reach back so far; keep older rows to fill the list.
        var items = unique(
          fresh.concat(lists.comments ? lists.comments.items : [])
        ).sort(function (a, b) {
          return isOwn(a) - isOwn(b) || new Date(b.date) - new Date(a.date);
        });
        setList("comments", { items: items.slice(0, ROWS) });
      }),
    ]).then(function () {
      root.querySelector(".gh-updated").textContent =
        "Live, checked " +
        new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    });
  }

  function warn(error) {
    console.warn("GitHub activity:", error.message);
  }

  function refresh() {
    lastCheck = Date.now();
    return loadPublished().catch(warn).then(loadLive).catch(warn);
  }

  root.querySelectorAll("[data-tab]").forEach(function (button) {
    button.addEventListener("click", function () {
      current = button.dataset.tab;
      root.querySelectorAll("[data-tab]").forEach(function (b) {
        b.setAttribute("aria-pressed", b === button);
      });
      drawList();
    });
  });

  function refreshIfDue() {
    if (!document.hidden && Date.now() - lastCheck >= POLL_MS) refresh();
  }

  refresh();
  setInterval(refreshIfDue, 5000);
  document.addEventListener("visibilitychange", refreshIfDue);
})();
