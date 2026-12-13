import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { Bell, CalendarDays, Check, ChevronLeft, ChevronRight, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { executeSql, isDesktopApp, selectRows } from "@/lib/database";

export const Route = createFileRoute("/_authenticated/_shell/daily-plan")({
  head: () => ({ meta: [{ title: "Daily Plan — Amanda" }, { name: "description", content: "Your university classes and recurring personal schedule." }] }),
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
  recurrence_days: string;
  recurrence_colors: string;
};

type Draft = Pick<PlanBlock, "date" | "title" | "start_time" | "end_time" | "kind" | "notes"> & {
  recurrence_days: number[];
  recurrence_colors: Record<number, string>;
};

const weekdays = [
  { short: "M", name: "Monday", color: "#3979E8" },
  { short: "T", name: "Tuesday", color: "#16A085" },
  { short: "W", name: "Wednesday", color: "#8B5CF6" },
  { short: "T", name: "Thursday", color: "#E58A24" },
  { short: "F", name: "Friday", color: "#D94F70" },
  { short: "S", name: "Saturday", color: "#0D9488" },
  { short: "S", name: "Sunday", color: "#C05BCB" },
];

function kigaliNow() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kigali", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "0";
  const base = new Date(`${get("year")}-${get("month")}-${get("day")}T12:00:00Z`);
  if (Number(get("hour")) >= 22) base.setUTCDate(base.getUTCDate() + 1);
  return base.toISOString().slice(0, 10);
}

function weekdayIndex(date: string) {
  return (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
}

function formatDate(date: string) {
  return new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
}

function formatWeekday(date: string) {
  return new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
}

function shiftDate(date: string, days: number) {
  const value = new Date(date + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function parseDays(value: string) {
  try {
    const parsed: unknown = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6) : [];
  } catch { return []; }
}

const emptyDraft = (date: string): Draft => ({ date, title: "", start_time: "09:00", end_time: "10:00", kind: "personal", notes: "", recurrence_days: [], recurrence_colors: {} });

function DailyPlanPage() {
  const queryClient = useQueryClient();
  const desktop = isDesktopApp();
  const [date, setDate] = useState(kigaliNow);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft(date));
  const [showEditor, setShowEditor] = useState(false);
  const [showRepeatPicker, setShowRepeatPicker] = useState(true);
  const { data: blocks = [], isLoading } = useQuery({
    queryKey: ["daily-plan", date],
    queryFn: () => selectRows<PlanBlock>("SELECT id, date, title, start_time, end_time, kind, notes, source, lecturer, room, group_name, source_url, recurrence_days, recurrence_colors FROM schedule_blocks WHERE date <= $1 ORDER BY date ASC, start_time ASC", [date]),
    enabled: desktop,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    const timer = window.setInterval(() => setDate(kigaliNow()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!desktop) return;
    void (async () => {
      try {
        const granted = await isPermissionGranted();
        if (!granted) await requestPermission();
      } catch {
        toast.warning("Enable Amanda notifications in Windows settings to receive class reminders.");
      }
    })();
  }, [desktop]);

  const items = useMemo(() => blocks.filter((block) => {
    if (block.date === date) return true;
    const days = parseDays(block.recurrence_days);
    return days.includes(weekdayIndex(date)) && date >= block.date;
  }).sort((a, b) => a.start_time.localeCompare(b.start_time)), [blocks, date]);

  function openNew() {
    setEditing(null);
    setShowRepeatPicker(true);
    setDraft(emptyDraft(date));
    setShowEditor(true);
  }

  function openEdit(block: PlanBlock) {
    setEditing(block.id);
    setShowRepeatPicker(true);
    setDraft({
      date: block.date, title: block.title, start_time: block.start_time, end_time: block.end_time,
      kind: block.kind, notes: block.notes, recurrence_days: parseDays(block.recurrence_days),
      recurrence_colors: (() => { try { return JSON.parse(block.recurrence_colors || "{}") as Record<number, string>; } catch { return {}; } })(),
    });
    setShowRepeatPicker(false);
    setShowEditor(true);
  }

  function setRepeatDays(days: number[]) {
    const colors = { ...draft.recurrence_colors };
    for (const day of days) colors[day] = weekdays[day]?.color ?? "#3979E8";
    setDraft({ ...draft, recurrence_days: days, recurrence_colors: colors });
  }

  async function saveBlock() {
    if (!draft.title.trim()) { toast.error("Add an activity name first."); return; }
    if (draft.end_time <= draft.start_time) { toast.error("End time must be later than start time."); return; }
    try {
      const days = JSON.stringify(draft.recurrence_days);
      const colors = JSON.stringify(draft.recurrence_colors);
      if (editing) {
        await executeSql("UPDATE schedule_blocks SET date=$1, title=$2, start_time=$3, end_time=$4, kind=$5, notes=$6, recurrence_days=$7, recurrence_colors=$8, updated_at=$9 WHERE id=$10", [draft.date, draft.title.trim(), draft.start_time, draft.end_time, draft.kind, draft.notes, days, colors, new Date().toISOString(), editing]);
      } else {
        await executeSql("INSERT INTO schedule_blocks (id, date, title, start_time, end_time, kind, notes, source, recurrence_days, recurrence_colors, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'manual',$8,$9,$10,$10)", [crypto.randomUUID(), draft.date, draft.title.trim(), draft.start_time, draft.end_time, draft.kind, draft.notes, days, colors, new Date().toISOString()]);
      }
      await queryClient.invalidateQueries({ queryKey: ["daily-plan"] });
      setShowEditor(false);
      toast.success(editing ? "Activity updated" : draft.recurrence_days.length ? "Repeating activity saved" : "Activity added");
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
      <div className="mb-7 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Your schedule · Kigali time</p>
          <h1 className="mt-2 truncate font-serif text-3xl tracking-tight sm:text-4xl">{formatWeekday(date)}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{formatDate(date)}</p>
        </div>
        <Button onClick={openNew} className="shrink-0"><Plus data-icon="inline-start" /> Add activity</Button>
      </div>

      <div className="mb-5 flex items-center justify-between rounded-xl border bg-card px-3 py-2">
        <Button variant="ghost" size="icon" aria-label="Previous day" onClick={() => setDate((value) => shiftDate(value, -1))}><ChevronLeft className="size-4" /></Button>
        <button type="button" className="flex items-center gap-2 text-sm font-medium" onClick={() => setDate(kigaliNow())}><Button type="button" size="icon" variant="ghost" aria-label="Show or hide repeat day calendar" onClick={() => setShowRepeatPicker((value) => !value)}><CalendarDays className="size-4 text-muted-foreground" /></Button> Jump to current day</button>
        <Button variant="ghost" size="icon" aria-label="Next day" onClick={() => setDate((value) => shiftDate(value, 1))}><ChevronRight className="size-4" /></Button>
      </div>

      {!desktop && <p className="rounded-lg border p-4 text-sm text-muted-foreground">Open Amanda desktop to manage your private daily plan on this device.</p>}
      {isLoading && <p className="text-sm text-muted-foreground">Loading your schedule…</p>}

      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        {items.length === 0 ? <div className="px-5 py-14 text-center"><CalendarDays className="mx-auto mb-3 size-7 text-muted-foreground" /><p className="text-sm font-medium">A clear day ahead</p><p className="mt-1 text-xs text-muted-foreground">Nothing scheduled for this day yet.</p><Button variant="link" size="sm" onClick={openNew}>Add your first activity</Button></div> :
          <div className="divide-y divide-border">{items.map((block) => {
            const days = parseDays(block.recurrence_days);
            const dayColor = days.length ? (JSON.parse(block.recurrence_colors || "{}") as Record<number, string>)[weekdayIndex(date)] || weekdays[weekdayIndex(date)]?.color || "#3979E8" : block.kind === "class" ? "var(--chart-2)" : "var(--chart-1)";
            return <div key={block.id} className="group flex items-center gap-4 px-4 py-4 sm:px-5">
              <div className="w-20 shrink-0"><p className="font-mono text-sm tabular-nums">{block.start_time}</p><p className="font-mono text-xs text-muted-foreground tabular-nums">{block.end_time}</p></div>
              <div className="h-11 w-1.5 shrink-0 rounded-full" style={{ background: dayColor }} />
              <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="truncate text-sm font-semibold">{block.title}</p>{days.length > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">Repeats weekly</span>}</div><p className="mt-0.5 text-xs text-muted-foreground">{block.kind === "class" ? "University class" : "Personal activity"}{block.lecturer ? " · " + block.lecturer : ""}{block.room ? " · " + block.room : ""}{block.notes ? " · " + block.notes : ""}</p>{block.source_url && <a className="mt-1 inline-block text-[11px] text-muted-foreground underline underline-offset-2" href={block.source_url} target="_blank" rel="noreferrer">Official timetable</a>}</div>
              <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100"><Button variant="ghost" size="icon" aria-label="Edit activity" onClick={() => openEdit(block)}><Pencil className="size-4" /></Button><Button variant="ghost" size="icon" aria-label="Delete activity" onClick={() => void deleteBlock(block.id)}><Trash2 className="size-4" /></Button></div>
            </div>;
          })}</div>}
      </div>

      {showEditor && <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/30 p-4" role="dialog" aria-modal="true" aria-label="Edit schedule activity">
        <div className="my-auto w-full max-w-md rounded-2xl border bg-background p-5 shadow-xl">
          <div className="mb-5 flex items-center justify-between"><div><h2 className="text-lg font-semibold">{editing ? "Edit activity" : "New activity"}</h2><p className="mt-0.5 text-xs text-muted-foreground">Set the time and choose when it repeats.</p></div><Button variant="ghost" size="icon" onClick={() => setShowEditor(false)}><X className="size-4" /></Button></div>
          <div className="space-y-4">
            <label className="block text-xs font-medium">Activity name<Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="e.g. Data Structures lecture" className="mt-1.5" /></label>
            <label className="block text-xs font-medium">First date<Input type="date" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} className="mt-1.5" /></label>
            <div className="grid grid-cols-2 gap-3"><label className="block text-xs font-medium">Starts<Input type="time" value={draft.start_time} onChange={(e) => setDraft({ ...draft, start_time: e.target.value })} className="mt-1.5" /></label><label className="block text-xs font-medium">Ends<Input type="time" value={draft.end_time} onChange={(e) => setDraft({ ...draft, end_time: e.target.value })} className="mt-1.5" /></label></div>
            <label className="block text-xs font-medium">Activity type<select className="mt-1.5 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft["kind"] })}><option value="class">University class</option><option value="personal">Personal activity</option></select></label>
            <div className="rounded-xl border p-3.5">
              <div className="mb-3 flex items-center justify-between"><div className="flex items-center gap-2"><CalendarDays className="size-4 text-muted-foreground" /><div><p className="text-xs font-semibold">Repeat</p><p className="text-[11px] text-muted-foreground">Choose the days this activity returns</p></div></div><span className="text-[10px] text-muted-foreground">{draft.recurrence_days.length ? `${draft.recurrence_days.length} days` : "Does not repeat"}</span></div>
              <div className={showRepeatPicker ? "mb-3 flex flex-wrap gap-1.5" : "hidden"}>
                <Button type="button" size="sm" variant="outline" onClick={() => setRepeatDays([0,1,2,3,4])}>Class week</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setRepeatDays([5,6])}>Weekends</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setRepeatDays([0,1,2,3,4,5,6])}>Every week</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setRepeatDays([])}>Never</Button>
              </div>
              <div className={showRepeatPicker ? "grid grid-cols-7 gap-1.5" : "hidden"}>
                {weekdays.map((day, index) => {
                  const selected = draft.recurrence_days.includes(index);
                  return <button key={day.name} type="button" aria-label={day.name} aria-pressed={selected} onClick={() => setRepeatDays(selected ? draft.recurrence_days.filter((value) => value !== index) : [...draft.recurrence_days, index].sort())} className="flex flex-col items-center gap-1.5 rounded-lg border px-1 py-2.5 text-xs font-semibold transition-colors" style={selected ? { backgroundColor: day.color, borderColor: day.color, color: "#fff" } : { backgroundColor: "transparent" }}><span>{day.short}</span><span className="text-[9px] font-normal">{day.name.slice(0,3)}</span></button>;
                })}
              </div>
              <p className="mt-2.5 text-[10px] leading-relaxed text-muted-foreground">Each selected weekday has its own solid color in your timetable. Repeats continue from the first date onward.</p>
            </div>
            <label className="block text-xs font-medium">Note (optional)<Input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="Room, topic, or reminder" className="mt-1.5" /></label>
          </div>
          <div className="mt-5 flex justify-end gap-2"><Button variant="outline" onClick={() => setShowEditor(false)}>Cancel</Button><Button onClick={() => void saveBlock()}><Check data-icon="inline-start" /> Save activity</Button></div>
        </div>
      </div>}
      <p className="mt-6 flex items-center gap-2 text-xs text-muted-foreground"><Bell className="size-3.5" /> Reminders arrive 10 minutes before an activity while Amanda is running. Your view advances automatically at 22:00 Kigali time.</p>
    </div>
  );
}
