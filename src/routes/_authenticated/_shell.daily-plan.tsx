import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { Bell, CalendarDays, Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { executeSql, isDesktopApp, selectRows } from "@/lib/database";

export const Route = createFileRoute("/_authenticated/_shell/daily-plan")({
  head: () => ({ meta: [{ title: "Daily Plan — Amanda" }, { name: "description", content: "A calm view of today and tomorrow." }] }),
  component: DailyPlanPage,
});

type PlanBlock = {
  id: string;
  date: string;
  title: string;
  start_time: string;
  end_time: string;
  kind: "class" | "personal";
  notes: string;
  source: string;
  lecturer: string;
  room: string;
  group_name: string;
  source_url: string;
};

type Draft = Omit<PlanBlock, "id">;

function kigaliDate(offset = 0) {
  const now = new Date();
  const kigali = new Date(now.getTime() + 2 * 60 * 60 * 1000 + offset * 24 * 60 * 60 * 1000);
  return kigali.toISOString().slice(0, 10);
}

function formatDay(date: string) {
  return new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
}

const emptyDraft = (date: string): Draft => ({ date, title: "", start_time: "09:00", end_time: "10:00", kind: "personal", notes: "" });

function DailyPlanPage() {
  const queryClient = useQueryClient();
  const desktop = isDesktopApp();
  const today = kigaliDate();
  const tomorrow = kigaliDate(1);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft(today));
  const [showEditor, setShowEditor] = useState(false);
  const { data: blocks = [], isLoading } = useQuery({
    queryKey: ["daily-plan", today, tomorrow],
    queryFn: () => selectRows<PlanBlock>("SELECT id, date, title, start_time, end_time, kind, notes, source, lecturer, room, group_name, source_url FROM schedule_blocks WHERE date IN ($1, $2) ORDER BY date ASC, start_time ASC", [today, tomorrow]),
    enabled: desktop,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    const setup = async () => {
      try {
        let granted = await isPermissionGranted();
        if (!granted) granted = (await requestPermission()) === "granted";
        if (!granted || !alive) return;
      } catch {
        // Permission can be enabled later in Windows settings; the planner remains usable.
      }
    };
    void setup();
    const check = async () => {
      const now = new Date();
      const nowKigali = new Date(now.getTime() + 2 * 60 * 60 * 1000);
      const currentDate = nowKigali.toISOString().slice(0, 10);
      const currentMinutes = nowKigali.getUTCHours() * 60 + nowKigali.getUTCMinutes();
      const upcoming = await selectRows<PlanBlock>("SELECT id, date, title, start_time, end_time, kind, notes, source, lecturer, room, group_name, source_url FROM schedule_blocks WHERE date = $1", [currentDate]).catch(() => []);
      for (const block of upcoming) {
        const [hour, minute] = block.start_time.split(":").map(Number);
        const start = hour * 60 + minute;
        const reminderKey = `amanda-plan-reminded:${block.id}:${block.date}`;
        if (start - 10 <= currentMinutes && currentMinutes < start && !localStorage.getItem(reminderKey)) {
          try {
            let granted = await isPermissionGranted();
            if (!granted) granted = (await requestPermission()) === "granted";
            if (granted) {
              sendNotification({ title: "Coming up in 10 minutes", body: block.title + " · " + block.start_time });
              localStorage.setItem(reminderKey, "1");
            }
          } catch { /* Notifications are best-effort; never block the planner. */ }
        }
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [desktop]);

  const grouped = useMemo(() => [today, tomorrow].map((date) => ({ date, items: blocks.filter((block) => block.date === date).sort((a, b) => a.start_time.localeCompare(b.start_time)) })), [blocks, today, tomorrow]);

  function openNew(date: string) {
    setEditing(null);
    setDraft(emptyDraft(date));
    setShowEditor(true);
  }

  function openEdit(block: PlanBlock) {
    setEditing(block.id);
    setDraft({ date: block.date, title: block.title, start_time: block.start_time, end_time: block.end_time, kind: block.kind, notes: block.notes });
    setShowEditor(true);
  }

  async function saveBlock() {
    if (!draft.title.trim()) { toast.error("Add an activity name first."); return; }
    if (draft.end_time <= draft.start_time) { toast.error("End time must be later than start time."); return; }
    try {
      if (editing) {
        await executeSql("UPDATE schedule_blocks SET date=$1, title=$2, start_time=$3, end_time=$4, kind=$5, notes=$6, updated_at=$7 WHERE id=$8", [draft.date, draft.title.trim(), draft.start_time, draft.end_time, draft.kind, draft.notes, new Date().toISOString(), editing]);
      } else {
        await executeSql("INSERT INTO schedule_blocks (id, date, title, start_time, end_time, kind, notes, source, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'manual',$8,$8)", [crypto.randomUUID(), draft.date, draft.title.trim(), draft.start_time, draft.end_time, draft.kind, draft.notes, new Date().toISOString()]);
      }
      await queryClient.invalidateQueries({ queryKey: ["daily-plan"] });
      setShowEditor(false);
      toast.success(editing ? "Activity updated" : "Activity added");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save this activity."); }
  }

  async function deleteBlock(id: string) {
    try {
      await executeSql("DELETE FROM schedule_blocks WHERE id=$1", [id]);
      await queryClient.invalidateQueries({ queryKey: ["daily-plan"] });
      toast.success("Activity removed");
    } catch { toast.error("Could not remove this activity."); }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-5 py-9 sm:px-8">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Your schedule · Kigali time</p>
          <h1 className="mt-2 font-serif text-4xl tracking-tight">Daily plan</h1>
          <p className="mt-2 text-sm text-muted-foreground">A clear look at what’s next. Classes and personal time, together.</p>
        </div>
        <Button onClick={() => openNew(today)} className="shrink-0"><Plus data-icon="inline-start" /> Add activity</Button>
      </div>

      {!desktop && <p className="rounded-lg border p-4 text-sm text-muted-foreground">Open Amanda desktop to manage your private daily plan on this device.</p>}
      {isLoading && <p className="text-sm text-muted-foreground">Loading your schedule…</p>}

      <div className="space-y-8">
        {grouped.map(({ date, items }, index) => (
          <section key={date}>
            <div className="mb-3 flex items-center justify-between">
              <div><h2 className="text-lg font-semibold">{index === 0 ? "Today" : "Tomorrow"}</h2><p className="text-xs text-muted-foreground">{formatDay(date)}</p></div>
              <Button variant="ghost" size="sm" onClick={() => openNew(date)}><Plus data-icon="inline-start" /> Add</Button>
            </div>
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              {items.length === 0 ? <div className="px-5 py-8 text-center"><CalendarDays className="mx-auto mb-2 size-5 text-muted-foreground" /><p className="text-sm text-muted-foreground">Nothing planned yet.</p><Button variant="link" size="sm" onClick={() => openNew(date)}>Add your first activity</Button></div> :
                <div className="divide-y divide-border">{items.map((block) => <div key={block.id} className="group flex items-center gap-4 px-4 py-4 sm:px-5">
                  <div className="w-24 shrink-0"><p className="font-mono text-sm tabular-nums">{block.start_time}</p><p className="font-mono text-xs text-muted-foreground tabular-nums">{block.end_time}</p></div>
                  <div className="h-9 w-1 shrink-0 rounded-full" style={{ background: block.kind === "class" ? "var(--chart-2)" : "var(--chart-1)" }} />
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{block.title}</p><p className="mt-0.5 text-xs text-muted-foreground">{block.kind === "class" ? "University class" : "Personal session"}{block.lecturer ? " · " + block.lecturer : ""}{block.room ? " · " + block.room : ""}{block.notes ? " · " + block.notes : ""}</p>{block.source_url && <a className="mt-1 inline-block text-[11px] text-muted-foreground underline underline-offset-2" href={block.source_url} target="_blank" rel="noreferrer">Official timetable</a>}</div>
                  <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100"><Button variant="ghost" size="icon" aria-label="Edit activity" onClick={() => openEdit(block)}><Pencil className="size-4" /></Button><Button variant="ghost" size="icon" aria-label="Delete activity" onClick={() => void deleteBlock(block.id)}><Trash2 className="size-4" /></Button></div>
                </div>)}</div>}
            </div>
          </section>
        ))}
      </div>

      {showEditor && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Edit schedule activity">
        <div className="w-full max-w-md rounded-xl border bg-background p-5 shadow-xl">
          <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-semibold">{editing ? "Edit activity" : "Add activity"}</h2><Button variant="ghost" size="icon" onClick={() => setShowEditor(false)}><X className="size-4" /></Button></div>
          <div className="space-y-3">
            <label className="block text-xs font-medium">Activity name<Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="e.g. Data Structures lecture" className="mt-1" /></label>
            <label className="block text-xs font-medium">Date<Input type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} className="mt-1" min={today} /></label>
            <div className="grid grid-cols-2 gap-3"><label className="block text-xs font-medium">Starts<Input type="time" value={draft.start_time} onChange={(e) => setDraft({ ...draft, start_time: e.target.value })} className="mt-1" /></label><label className="block text-xs font-medium">Ends<Input type="time" value={draft.end_time} onChange={(e) => setDraft({ ...draft, end_time: e.target.value })} className="mt-1" /></label></div>
            <label className="block text-xs font-medium">Type<select className="mt-1 h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft["kind"] })}><option value="class">University class</option><option value="personal">Personal session</option></select></label>
            <label className="block text-xs font-medium">Short note (optional)<Input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="Room, topic, or reminder" className="mt-1" /></label>
          </div>
          <div className="mt-5 flex justify-end gap-2"><Button variant="outline" onClick={() => setShowEditor(false)}>Cancel</Button><Button onClick={() => void saveBlock()}><Check data-icon="inline-start" /> Save activity</Button></div>
        </div>
      </div>}
      <p className="mt-8 flex items-center gap-2 text-xs text-muted-foreground"><Bell className="size-3.5" /> Desktop reminders are sent 10 minutes before an activity while Amanda is running.</p>
    </div>
  );
}
