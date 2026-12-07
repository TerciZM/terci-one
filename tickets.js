(() => {
  const $ = id => document.getElementById(id);
  const states = ["Open", "In Progress", "Waiting on Customer", "Resolved", "Closed"];
  const priorities = ["Low", "Normal", "High", "Urgent"];
  const categories = ["Starlink", "CCTV", "Networking & Fibre", "Access Control", "Billing", "Other"];
  const filters = $("ticket-filters"), create = $("ticket-create"), update = $("ticket-update");
  const dialog = $("ticket-dialog"), params = new URLSearchParams(location.search);
  const customerId = params.get("customer_id");
  let page = 1, ticketId, listRequest = 0, detailRequest = 0, busy = false;
  const options = (select, values) => values.forEach(value => select.add(new Option(value,value)));
  const date = value => new Date(value.replace(" ","T") + "Z").toLocaleString("en-GB", {timeZone:"Africa/Lusaka", dateStyle:"medium", timeStyle:"short"});
  options($("filter-status"), states);
  options($("filter-priority"), priorities);
  options(create.elements.category, categories);
  options(create.elements.priority, priorities);
  options(update.elements.status, states);
  options(update.elements.priority, priorities);

  async function api(url, method = "GET", body) {
    const response = await fetch(url, {method, headers: body ? {"Content-Type":"application/json"} : {}, body: body ? JSON.stringify(body) : undefined});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(data.error || "Could not complete the request.");
    return data;
  }

  async function list() {
    const current = ++listRequest, query = new URLSearchParams(new FormData(filters));
    if (customerId) query.set("customer_id", customerId);
    query.set("page", page);
    $("ticket-message").textContent = "Loading tickets…";
    $("ticket-prev").disabled = $("ticket-next").disabled = true;
    try {
      const data = await api("/api/tickets?" + query);
      if (current !== listRequest) return;
      const pages = Math.max(1, Math.ceil(data.total / 25));
      if (page > pages) { page = pages; return list(); }
      const rows = $("ticket-rows");
      rows.replaceChildren();
      for (const t of data.tickets) {
        const row = rows.insertRow();
        const link = document.createElement("a");
        const target = new URLSearchParams(location.search);
        target.delete("new");
        target.set("id", t.id);
        link.href = "tickets.html?" + target;
        link.className = "invoice-number-link";
        link.textContent = t.ticket_number;
        link.onclick = event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); openTicket(t.id);
        };
        row.insertCell().append(link);
        for (const value of [t.subject,t.display_customer,t.priority,t.status,t.assignee || "Unassigned",date(t.updated_at)]) row.insertCell().textContent = value;
      }
      $("ticket-message").textContent = data.total ? "" : "No tickets match these filters.";
      $("ticket-page").textContent = `Page ${page} of ${pages} · ${data.total} tickets`;
      $("ticket-prev").disabled = page <= 1;
      $("ticket-next").disabled = page >= pages;
    } catch (error) {
      if (current !== listRequest) return;
      $("ticket-rows").replaceChildren();
      $("ticket-page").textContent = "";
      $("ticket-message").textContent = error.message;
    }
  }

  function showError(message) {
    $("ticket-error").hidden = !message;
    $("ticket-error").textContent = message || "";
  }

  function openNew() {
    ++detailRequest;
    create.reset();
    create.elements.customer_id.value = customerId || "";
    create.elements.priority.value = "Normal";
    showError("");
    $("ticket-title").textContent = "New support ticket";
    create.hidden = false;
    $("ticket-detail").hidden = true;
    if (!dialog.open) dialog.showModal();
  }

  async function openTicket(id) {
    const current = ++detailRequest;
    create.hidden = true;
    $("ticket-detail").hidden = true;
    $("ticket-title").textContent = "Loading ticket…";
    showError("");
    if (!dialog.open) dialog.showModal();
    try {
      const t = await api("/api/tickets?id=" + encodeURIComponent(id));
      if (current !== detailRequest || !dialog.open) return;
      ticketId = t.id;
      $("ticket-title").textContent = t.ticket_number + " · " + t.subject;
      $("ticket-meta").textContent = `${t.display_customer} · ${t.category} · Opened ${date(t.created_at)}`;
      $("ticket-description").textContent = t.description;
      for (const key of ["status","priority","assignee"]) update.elements[key].value = t[key];
      update.elements.note.value = "";
      $("ticket-events").replaceChildren();
      for (const entry of [...t.events,{created_at:t.created_at,detail:"Ticket opened"}]) {
        const item = document.createElement("li"), time = document.createElement("small"), detail = document.createElement("p");
        time.textContent = date(entry.created_at);
        detail.textContent = entry.detail;
        item.append(time,detail);
        $("ticket-events").append(item);
      }
      $("ticket-detail").hidden = false;
    } catch (error) {
      if (current !== detailRequest || !dialog.open) return;
      $("ticket-title").textContent = "Support ticket";
      showError(error.message);
    }
  }

  async function submit(event, method) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget, button = form.querySelector('[type="submit"]');
    const payload = Object.fromEntries(new FormData(form));
    if (method === "PATCH") payload.id = ticketId;
    else if (customerId) payload.customer_id = customerId;
    busy = button.disabled = $("ticket-close").disabled = true;
    showError("");
    try {
      const result = await api("/api/tickets", method, payload);
      if (method === "POST") { filters.reset(); page = 1; }
      await openTicket(result.id || payload.id);
      list();
    } catch (error) { showError(error.message); }
    finally { busy = button.disabled = $("ticket-close").disabled = false; }
  }

  filters.onsubmit = event => { event.preventDefault(); page = 1; list(); };
  filters.onchange = event => { if (event.target.tagName === "SELECT") { page = 1; list(); } };
  $("ticket-prev").onclick = () => { page--; list(); };
  $("ticket-next").onclick = () => { page++; list(); };
  $("ticket-close").onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  $("new-ticket").onclick = openNew;
  create.onsubmit = event => submit(event,"POST");
  update.onsubmit = event => submit(event,"PATCH");
  list();
  if (params.has("id")) openTicket(params.get("id"));
  api("/api/customers").then(customers => {
    const selected = customers.find(c => String(c.id) === customerId);
    if (customerId) {
      const scope = $("customer-scope"), back = document.createElement("a");
      back.textContent = selected ? (selected.display_name || selected.name) : "Customer profile";
      back.href = "customer-profile.html?id=" + encodeURIComponent(customerId);
      scope.replaceChildren("Tickets for ", back);
      scope.hidden = false;
    }
    for (const c of customers) create.elements.customer_id.add(new Option(
      [c.display_name || c.name,c.customer_number].filter(Boolean).join(" · "), c.id));
    if (selected) create.elements.customer_id.disabled = true;
    $("new-ticket").disabled = Boolean(customerId && !selected);
    if (params.get("new") === "1" && !$("new-ticket").disabled && !dialog.open) openNew();
  }).catch(error => { $("new-ticket").textContent = "Customer list unavailable"; console.error(error); });
})();
