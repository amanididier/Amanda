import type { QueryClient } from "@tanstack/react-query";

import { executeSql, selectRows } from "@/lib/database";

const OFFICIAL_SOURCE = "https://raw.githubusercontent.com/amanididier/cst-timetable/main/public/data/official-timetable.json";
const GROUP_ID = "g7800";
const SYNC_KEY = "amanda-official-timetable-sync";
const INITIAL_SYNC_KEY = "amanda-official-timetable-initial-sync";

type OfficialTimetable = {
  classes?: Array<{ id: string; name?: string; sourceUrl?: string }>;
  sessions?: Array<{
    id: string;
    classId: string;
    date?: string;
    title: string;
    start: string;
    end: string;
    lecturer?: string;
    room?: string;
  }>;
};

function kigaliParts(now = new Date()) {
  const dateParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Kigali",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Kigali",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [hour = "0", minute = "0"] = timeParts.split(":");
  return { date: dateParts, minutes: Number(hour) * 60 + Number(minute) };
}

let syncPromise: Promise<number> | null = null;

export async function syncOfficialComputerScienceYearOne(queryClient?: QueryClient, markDailyRefresh = true) {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    const response = await fetch(OFFICIAL_SOURCE, { cache: "no-store" });
    if (!response.ok) throw new Error("The official timetable feed returned HTTP " + response.status);
    const data = (await response.json()) as OfficialTimetable;
    const group = data.classes?.find((item) => item.id === GROUP_ID);
    const sessions = (data.sessions ?? []).filter((item) => item.classId === GROUP_ID && item.date);
    if (!group || sessions.length === 0) {
      throw new Error("The official feed did not contain the Computer Science Year 1 group. Existing timetable data was kept.");
    }

    const timestamp = new Date().toISOString();
    const ids = new Set<string>();
    for (const session of sessions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(session.date ?? "") || !/^\d{2}:\d{2}$/.test(session.start) || !/^\d{2}:\d{2}$/.test(session.end) || session.end <= session.start) continue;
      ids.add(session.id);
      await executeSql(
        "INSERT OR REPLACE INTO schedule_blocks (id, date, title, start_time, end_time, kind, notes, source, external_id, class_id, lecturer, room, group_name, source_url, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'class','',$6,$7,$8,$9,$10,$11,$12,$13,$13)",
        [session.id, session.date, session.title, session.start, session.end, "official", session.id, GROUP_ID, session.lecturer ?? "Not specified", session.room ?? "Not specified", group.name ?? "Year 1 Computer Science", group.sourceUrl ?? "https://timetable-cst.ur.ac.rw/resource/g7800.html", timestamp],
      );
    }
    if (ids.size === 0) throw new Error("The official feed contained no valid dated classes. Existing timetable data was kept.");

    const previous = await selectRows<{ id: string; external_id: string | null }>(
      "SELECT id, external_id FROM schedule_blocks WHERE source = 'official' AND class_id = $1",
      [GROUP_ID],
    );
    for (const item of previous) {
      if (item.external_id && !ids.has(item.external_id)) {
        await executeSql("DELETE FROM schedule_blocks WHERE id = $1", [item.id]);
      }
    }

    const { date } = kigaliParts();
    localStorage.setItem(INITIAL_SYNC_KEY, "1");
    if (markDailyRefresh) localStorage.setItem(SYNC_KEY, date);
    if (queryClient) await queryClient.invalidateQueries({ queryKey: ["daily-plan"] });
    return ids.size;
  })().finally(() => {
    syncPromise = null;
  });
  return syncPromise;
}

export function startDailyOfficialTimetableRefresh(queryClient: QueryClient) {
  let stopped = false;
  const check = async () => {
    if (stopped) return;
    const { date, minutes } = kigaliParts();
    const lastSyncDate = localStorage.getItem(SYNC_KEY);
    const initialSyncDone = localStorage.getItem(INITIAL_SYNC_KEY) === "1";
    if (initialSyncDone && (lastSyncDate === date || minutes < 20 * 60)) return;
    try {
      const count = await syncOfficialComputerScienceYearOne(queryClient, minutes >= 20 * 60);
      console.info(`Amanda synced ${count} official Computer Science Year 1 sessions for ${date} (Africa/Kigali).`);
    } catch (error) {
      console.error("Amanda could not refresh the official university timetable; keeping the last valid copy.", error);
    }
  };
  void check();
  const interval = window.setInterval(() => void check(), 60_000);
  return () => {
    stopped = true;
    window.clearInterval(interval);
  };
}
