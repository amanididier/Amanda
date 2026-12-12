import { isPermissionGranted, sendNotification } from "@tauri-apps/plugin-notification";

import { selectRows } from "@/lib/database";

type UpcomingBlock = {
  id: string;
  title: string;
  start_time: string;
};

function kigaliClock() {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Kigali", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Kigali", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const [hour = "0", minute = "0"] = time.split(":");
  return { date, minutes: Number(hour) * 60 + Number(minute) };
}

export function startDailyPlanNotifications() {
  let stopped = false;
  let checking = false;
  const check = async () => {
    if (stopped || checking) return;
    checking = true;
    try {
      const { date, minutes } = kigaliClock();
      const permission = await isPermissionGranted();
      if (!permission) return;
      const blocks = await selectRows<UpcomingBlock>(
        "SELECT id, title, start_time FROM schedule_blocks WHERE date = $1",
        [date],
      );
      for (const block of blocks) {
        const [hour = "0", minute = "0"] = block.start_time.split(":");
        const start = Number(hour) * 60 + Number(minute);
        const key = `amanda-plan-reminded:${block.id}:${date}`;
        if (start - 10 <= minutes && minutes < start && !localStorage.getItem(key)) {
          await sendNotification({ title: "Coming up in 10 minutes", body: block.title + " · " + block.start_time });
          localStorage.setItem(key, "1");
        }
      }
    } catch (error) {
      console.error("Amanda could not send a daily plan reminder.", error);
    } finally {
      checking = false;
    }
  };
  void check();
  const timer = window.setInterval(() => void check(), 30_000);
  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}
