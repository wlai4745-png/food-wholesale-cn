// Core ListView supplies the query, paging and permissions. The footer uses the
// same query, never a sum of just the rows that happen to be on screen.
;(() => {
  const desk = window.FoodDesk;
  if (!desk?.enabled || !desk.manager) return;
  const definitions = {
    "Sales Invoice": ["outstanding_amount", "!=", 0, "未结清"],
    "Purchase Receipt": ["per_billed", "<", 100, "未结算"],
    "Payment Entry": ["unallocated_amount", ">", 0, "未核销"]
  };

  function choices(dt) {
    const [field, op, amount, pending] = definitions[dt];
    const state = value => [dt, "docstatus", "=", String(value)];
    const today = moment(frappe.datetime.get_today(), "YYYY-MM-DD");
    const date = (m) => m.format("YYYY-MM-DD");
    const exact = (m) => [[dt, "posting_date", "=", date(m)]];
    const span = (m, unit) => [[dt, "posting_date", "Between",
      [date(m.clone().startOf(unit)), date(m.clone().endOf(unit))]]];
    return {
      status: {
        "全部": [], "草稿": [state(0)], "已审核": [state(1)],
        [pending]: [state(1), [dt, field, op, amount]], "已作废": [state(2)]
      },
      date: {
        "不限日期": [], "今天": exact(today), "昨天": exact(today.clone().subtract(1, "day")),
        "本周": span(today, "isoWeek"), "本月": span(today, "month"),
        "上月": span(today.clone().subtract(1, "month"), "month")
      }
    };
  }

  function belongs(dt, group, filter) {
    return filter[0] === dt && (group === "date" ? filter[1] === "posting_date" :
      ["docstatus", "status", definitions[dt][0]].includes(filter[1]));
  }

  function selected(expected, current) {
    return expected.length === current.length && expected.every(e => current.some(c =>
      e[1] === c[1] && e[2].toLowerCase() === c[2].toLowerCase() && String(e[3]) === String(c[3])));
  }

  async function switchFilter(view, group, label) {
    const { doctype: dt, filter_area: area } = view;
    // Keep native customer, supplier, payment mode and other user criteria.
    const retained = area.get().filter(f => !belongs(dt, group, f));
    const next = retained.concat(choices(dt)[group][label]);
    view.fdFilters.find("button").prop("disabled", true);
    try {
      await area.clear(false);
      await area.set(next);
      view.start = 0;
      await view.refresh_now();
    } finally {
      view.fdFilters.find("button").prop("disabled", false);
    }
  }

  function setup(view) {
    if (view.fdFilters || !view.filter_area) return;
    const dt = view.doctype;
    const bar = $('<div class="fd-filters">').insertBefore(view.$frappe_list);
    view.fdFilters = bar;
    view.fdTotal = $('<div class="fd-list-total" aria-live="polite">');
    for (const [group, options] of Object.entries(choices(dt))) {
      const row = $('<div role="group">').attr("aria-label", group === "date" ? "过账日期" : "单据状态").appendTo(bar);
      for (const label of Object.keys(options)) {
        const button = $('<button type="button">').text(label).attr("data-group", group).appendTo(row);
        if (label === definitions[dt][3]) button.attr("title", "已审核且" + label);
        button.on("click", () => switchFilter(view, group, label));
      }
    }
  }

  async function totals(view) {
    if (!view.fdFilters) return;
    const dt = view.doctype, filters = view.get_filters_for_args(), options = choices(dt);
    const version = view.refresh_id;
    view.fdFilters.find("button").each((_i, button) => {
      const group = button.dataset.group;
      button.setAttribute("aria-pressed", String(selected(options[group][button.textContent],
        filters.filter(f => belongs(dt, group, f)))));
    });
    const footer = view.fdTotal.text("正在汇总…");
    if (view.data.length) footer.insertBefore(view.$paging_area.find(".level-right"));
    else footer.appendTo(view.$no_result);
    try {
      const result = await desk.call("list_total", { doctype: dt, filters });
      if (version !== view.refresh_id) return;
      footer.empty();
      const fields = [["筛选合计", result.count + " 张"], ["总金额", desk.money(result.amount)],
        [definitions[dt][3], desk.money(result.unpaid)]];
      for (const [title, value] of fields) {
        const pair = $("<span>").text(title).appendTo(footer);
        $("<b>").text(value).appendTo(pair);
      }
    } catch {
      if (version === view.refresh_id) footer.text("暂时无法汇总，请刷新");
    }
  }

  // Each DocType ships its own native list settings. Extend only loaded ones.
  for (const dt of Object.keys(definitions)) {
    const settings = frappe.listview_settings[dt];
    if (!settings || settings.fdInstalled) continue;
    settings.fdInstalled = true;
    const { onload, refresh } = settings;
    settings.onload = function(view) {
      onload?.call(this, view);
      if (desk.enabled && view.view === "List") setup(view);
    };
    settings.refresh = function(view) {
      refresh?.call(this, view);
      if (desk.enabled && view.view === "List") totals(view);
    };
  }
})();
