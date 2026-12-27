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
      link.appendChild(el("span", "gh-item-title", item.title));
      link.appendChild(
        el("span", "gh-item-meta", [
          item.repo,
          item.state,
          day(item.date, { month: "short", day: "numeric" }),
        ].filter(Boolean).join(" · "))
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

  function loadPublished() {
    return getJSON(root.dataset.src).then(function (data) {
      drawHeatmap(data.calendar);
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
