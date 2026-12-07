const statuses = ["Open", "In Progress", "Waiting on Customer", "Resolved", "Closed"];
const priorities = ["Low", "Normal", "High", "Urgent"];
const categories = ["Starlink", "CCTV", "Networking & Fibre", "Access Control", "Billing", "Other"];
const json = (data, status = 200) => Response.json(data, {status, headers: {"Cache-Control": "no-store"}});
const idOf = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const number = id => `TKT-${String(id).padStart(4, "0")}`;
const trim = value => typeof value === "string" ? value.trim() : "";
const select = "SELECT t.*, COALESCE(c.name, t.customer_name) AS display_customer FROM support_tickets t LEFT JOIN customers c ON c.id=t.customer_id";

async function ensureTables(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      subject TEXT NOT NULL, description TEXT NOT NULL,
      category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL,
      assignee TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS support_ticket_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
      detail TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare("CREATE INDEX IF NOT EXISTS support_ticket_customer ON support_tickets(customer_id, id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS support_event_ticket ON support_ticket_events(ticket_id, id)")
  ]);
}

function present(ticket) {
  return {...ticket, ticket_number: number(ticket.id)};
}

export async function onRequestGet({env, request}) {
  try {
    const db = env.DB;
    const params = new URL(request.url).searchParams;
    const id = idOf(params.get("id")), customerId = idOf(params.get("customer_id"));
    const status = params.get("status") || "", priority = params.get("priority") || "";
    if ((params.has("id") && !id) || (params.has("customer_id") && !customerId) ||
        (status && !statuses.includes(status)) || (priority && !priorities.includes(priority))) {
      return json({error: "Invalid ticket filter."}, 400);
    }
    await ensureTables(db);
    if (id) {
      const ticket = await db.prepare(select + " WHERE t.id=?").bind(id).first();
      if (!ticket) return json({error: "Ticket not found."}, 404);
      const events = await db.prepare("SELECT * FROM support_ticket_events WHERE ticket_id=? ORDER BY id DESC").bind(id).all();
      return json({...present(ticket), events: events.results});
    }
    const where = [], args = [];
    const q = trim(params.get("q")).slice(0, 150);
    if (customerId) { where.push("t.customer_id=?"); args.push(customerId); }
    if (status) { where.push("t.status=?"); args.push(status); }
    if (priority) { where.push("t.priority=?"); args.push(priority); }
    if (q) {
      where.push("instr(lower(t.subject || ' ' || COALESCE(c.name,t.customer_name) || ' ' || t.assignee || ' ' || printf('TKT-%04d',t.id)), lower(?))>0");
      args.push(q);
    }
    const page = Math.min(idOf(params.get("page")) || 1, 1000000);
    const filter = where.length ? " WHERE " + where.join(" AND ") : "";
    const [rows, total] = await db.batch([
      db.prepare(select + filter + " ORDER BY t.updated_at DESC,t.id DESC LIMIT 25 OFFSET ?").bind(...args, (page-1)*25),
      db.prepare("SELECT COUNT(*) AS total FROM support_tickets t LEFT JOIN customers c ON c.id=t.customer_id" + filter).bind(...args)
    ]);
    return json({tickets: rows.results.map(present), total: total.results[0].total, page});
  } catch (error) {
    console.error(error);
    return json({error: "Could not load support tickets."}, 500);
  }
}

export async function onRequestPost({env, request}) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({error: "Invalid ticket request."}, 400);
  const customerId = idOf(body.customer_id), subject = trim(body.subject), description = trim(body.description);
  const {category, priority} = body, assignee = trim(body.assignee);
  if (!customerId || !subject || subject.length > 160 || !description || description.length > 5000 ||
      !categories.includes(category) || !priorities.includes(priority) || assignee.length > 100) {
    return json({error: "Enter a valid customer, subject, description, category and priority."}, 400);
  }
  try {
    const db = env.DB;
    await ensureTables(db);
    const result = await db.prepare(`INSERT INTO support_tickets
      (customer_id,customer_name,subject,description,category,priority,status,assignee)
      SELECT id,name,?,?,?,?, 'Open',? FROM customers WHERE id=? RETURNING id`)
      .bind(subject, description, category, priority, assignee, customerId).first();
    if (!result) return json({error: "Customer not found."}, 404);
    return json({id: result.id, ticket_number: number(result.id)}, 201);
  } catch (error) {
    console.error(error);
    return json({error: "Could not create the ticket."}, 500);
  }
}

export async function onRequestPatch({env, request}) {
  const body = await request.json().catch(() => null);
  const id = idOf(body?.id), status = body?.status, priority = body?.priority;
  const assignee = trim(body?.assignee), note = trim(body?.note);
  if (!id || !statuses.includes(status) || !priorities.includes(priority) || assignee.length > 100 || note.length > 5000) {
    return json({error: "Enter valid ticket details."}, 400);
  }
  try {
    const db = env.DB;
    await ensureTables(db);
    const [event, update] = await db.batch([
      db.prepare(`INSERT INTO support_ticket_events (ticket_id, detail)
        SELECT id, trim(
          CASE WHEN status<>? THEN 'Status: '||status||' → '||?||char(10) ELSE '' END ||
          CASE WHEN priority<>? THEN 'Priority: '||priority||' → '||?||char(10) ELSE '' END ||
          CASE WHEN assignee<>? THEN 'Assigned to: '||COALESCE(NULLIF(?,''),'Unassigned')||char(10) ELSE '' END ||
          ?
        ) FROM support_tickets WHERE id=? AND (status<>? OR priority<>? OR assignee<>? OR ?<>'')`)
        .bind(status,status,priority,priority,assignee,assignee,note,id,status,priority,assignee,note),
      db.prepare(`UPDATE support_tickets SET status=?,priority=?,assignee=?,
        updated_at=CASE WHEN changes()>0 THEN CURRENT_TIMESTAMP ELSE updated_at END
        WHERE id=?`).bind(status,priority,assignee,id)
    ]);
    if (!update.meta.changes) return json({error: "Ticket not found."}, 404);
    return json({ok:true, logged: Boolean(event.meta.changes)});
  } catch (error) {
    console.error(error);
    return json({error: "Could not update the ticket."}, 500);
  }
}
