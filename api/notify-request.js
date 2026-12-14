// Runs server-side on Vercel. When a customer submits a request form, the front-end pings this
// endpoint and it drops a task into Todoist (Screens > Customers) that is due right now, so
// Todoist sends a push notification to Nate's phone. The token lives only in the
// TODOIST_API_TOKEN environment variable (same one todoist-sync uses).
const TYPE_LABELS = {
  estimate: "estimate request",
  dropoff: "drop-off",
  question: "question",
};

const clip = (v, n) => String(v || "").replace(/\s+/g, " ").trim().slice(0, n);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const token = process.env.TODOIST_API_TOKEN;
  if (!token) return res.status(500).json({ error: "TODOIST_API_TOKEN is not configured" });

  const body = req.body || {};
  const name = clip(body.customerName, 60) || "Someone";
  const phone = clip(body.phone, 20);
  const typeKey = clip(body.requestType, 20).toLowerCase();
  const typeLabel = TYPE_LABELS[typeKey] || "request";
  const note = clip(body.note, 300);

  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  try {
    const pRes = await fetch("https://api.todoist.com/api/v1/projects", { headers });
    if (!pRes.ok) return res.status(pRes.status).json({ error: "Couldn't fetch projects" });
    const pData = await pRes.json();
    const projects = Array.isArray(pData) ? pData : (pData.results || pData.items || []);
    const screens = projects.find((p) => (p.name || "").toLowerCase() === "screens");
    if (!screens) return res.status(404).json({ error: 'No project named "Screens" found' });

    // Put it in the Customers section if there is one; otherwise it just lands in Screens.
    let sectionId = null;
    try {
      const sRes = await fetch(`https://api.todoist.com/api/v1/sections?project_id=${screens.id}`, { headers });
      if (sRes.ok) {
        const sData = await sRes.json();
        const sections = Array.isArray(sData) ? sData : (sData.results || sData.items || []);
        const customers = sections.find((s) => (s.name || "").toLowerCase() === "customers");
        if (customers) sectionId = customers.id;
      }
    } catch (e) {}

    // Due a minute from now: a task with a due time pings at that time (Todoist's default
    // "at time of task" reminder), so Nate gets a phone notification.
    const due = new Date(Date.now() + 60 * 1000);
    due.setMilliseconds(0);
    const task = {
      content: `New ${typeLabel}: ${name}${phone ? ` (${phone})` : ""}`,
      description: note ? `${note}\n\nOpen the Inbox in the tracker for the full request.` : "Open the Inbox in the tracker for the full request.",
      project_id: screens.id,
      due_datetime: due.toISOString().replace(".000Z", "Z"),
      priority: 3,
    };
    if (sectionId) task.section_id = sectionId;

    const tRes = await fetch("https://api.todoist.com/api/v1/tasks", { method: "POST", headers, body: JSON.stringify(task) });
    if (!tRes.ok) {
      const errText = await tRes.text();
      return res.status(tRes.status).json({ error: `Couldn't create task: ${errText}` });
    }
    // Belt and suspenders: also attach an explicit push reminder at the due time, so the ping
    // doesn't depend on Todoist's "at time of task" default. Best effort: the task already exists.
    try {
      const created = await tRes.json();
      if (created && created.id) {
        await fetch("https://api.todoist.com/api/v1/reminders", {
          method: "POST",
          headers,
          body: JSON.stringify({ item_id: created.id, reminder_type: "relative", minute_offset: 0, service: "push" }),
        });
      }
    } catch (e) {}

    return res.status(200).json({ success: true });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
