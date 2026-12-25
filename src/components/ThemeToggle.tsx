"use client";

import { useEffect, useState } from "react";
import { GlassButton } from "@/components/liquid-glass";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { MoonIcon, SunIcon } from "./icons";

type Theme = "dark" | "light";

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    setTheme(current === "light" ? "light" : "dark");
  }, []);

  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("v2ex-theme", next);
    } catch {
      // Storage can be unavailable in private mode; theme still applies for this page view.
    }
  }

  const label = theme === "dark" ? "切换到浅色模式" : "切换到深色模式";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <GlassButton
          size="md"
          className="w-10 !px-0"
          onClick={toggleTheme}
          aria-label={label}
          title={label}
        >
          {theme === "dark" ? <SunIcon /> : <MoonIcon />}
        </GlassButton>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
