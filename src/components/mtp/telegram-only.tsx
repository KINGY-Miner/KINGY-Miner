import { APP_NAME } from "@/lib/mtp/config";
import { LOGO_SRC } from "./brand-logo";
import { RgbBackground } from "./rgb-background";

export function TelegramOnly() {
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center px-6 text-center text-fg">
      <RgbBackground />
      <div className="relative z-10 flex flex-col items-center">
        <img src={LOGO_SRC} alt="" width={96} height={96} className="size-[96px] object-contain" />
        <h1 className="rgb-text mt-5 font-display text-2xl font-bold tracking-tight">{APP_NAME}</h1>
        <p className="mt-3 max-w-[28ch] text-sm leading-relaxed text-muted">
          Please open this from Telegram. {APP_NAME} only runs inside the official Mini App.
        </p>
      </div>
    </main>
  );
}
