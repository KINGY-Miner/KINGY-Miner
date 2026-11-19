import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { isSoundOn, playBell, setSoundOn, unlockAudio } from "./sound";

export function SoundToggle() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    setOn(isSoundOn());
  }, []);
  return (
    <button
      type="button"
      aria-label={on ? "Mute notification sound" : "Turn on notification sound"}
      className="flex size-8 items-center justify-center rounded-md bg-elevated text-muted hover:text-fg"
      onClick={() => {
        const next = !on;
        setOn(next);
        setSoundOn(next);
        unlockAudio();
        if (next) playBell("claim");
      }}
    >
      {on ? <Bell className="size-4" /> : <BellOff className="size-4" />}
    </button>
  );
}
