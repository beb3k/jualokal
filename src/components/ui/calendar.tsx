import { ChevronLeft, ChevronRight } from "@/components/ui/animated-icons";
import * as React from "react";
import { DayPicker } from "react-day-picker";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type CalendarProps = React.ComponentProps<typeof DayPicker>;

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  components: userComponents,
  ...props
}: CalendarProps) {
  const defaultClassNames = {
    months: "relative flex flex-col sm:flex-row gap-4",
    month: "w-full",
    month_caption: "relative mx-10 mb-2 flex h-9 items-center justify-center z-20",
    caption_label: "text-sm font-semibold text-[#17251e] tracking-[-0.01em]",
    nav: "absolute top-0 flex w-full justify-between z-10",
    button_previous: cn(
      buttonVariants({ variant: "ghost" }),
      "size-9 p-0 text-[#42554b] hover:bg-[#edf7e5] hover:text-[#173c2b] rounded-full",
    ),
    button_next: cn(
      buttonVariants({ variant: "ghost" }),
      "size-9 p-0 text-[#42554b] hover:bg-[#edf7e5] hover:text-[#173c2b] rounded-full",
    ),
    weekdays: "flex",
    weekday:
      "size-9 p-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#42554b]/80 flex items-center justify-center",
    weeks: "flex flex-col gap-0.5",
    week: "flex w-full",
    day: "group relative size-9 px-0 text-sm",
    day_button:
      "relative flex size-9 items-center justify-center whitespace-nowrap rounded-lg p-0 text-[#17251e] font-medium outline-offset-2 transition-colors duration-150 focus:outline-none focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#173c2b]/60 hover:bg-[#edf7e5] hover:text-[#173c2b] group-data-[selected]:bg-[#173c2b] group-data-[selected]:text-[#fbfef8] group-data-[selected]:hover:bg-[#173c2b] group-data-[selected]:hover:text-[#fbfef8] group-data-[disabled]:pointer-events-none group-data-[disabled]:text-[#42554b]/30 group-data-[disabled]:line-through group-data-[outside]:text-[#42554b]/35 group-data-[outside]:group-data-[selected]:text-[#fbfef8]",
    range_start: "range-start",
    range_end: "range-end",
    range_middle: "range-middle",
    today:
      "*:after:pointer-events-none *:after:absolute *:after:bottom-1 *:after:start-1/2 *:after:z-10 *:after:size-[4px] *:after:-translate-x-1/2 *:after:rounded-full *:after:bg-[#173c2b] [&[data-selected]>*]:after:bg-[#ccfb5e] [&[data-disabled]>*]:after:bg-[#42554b]/30",
    outside: "text-[#42554b]/35",
    hidden: "invisible",
    week_number: "size-9 p-0 text-xs font-medium text-[#42554b]/70",
  };

  const mergedClassNames = Object.keys(defaultClassNames).reduce(
    (acc, key) => {
      const typedKey = key as keyof typeof defaultClassNames;
      const customClass = classNames?.[typedKey as keyof typeof classNames];
      acc[typedKey] = customClass
        ? cn(defaultClassNames[typedKey], customClass)
        : defaultClassNames[typedKey];
      return acc;
    },
    {} as Record<keyof typeof defaultClassNames, string>,
  );

  const defaultComponents = {
    Chevron: ({
      orientation,
      className: iconClassName,
      size: _size,
      disabled: _disabled,
    }: {
      orientation?: "left" | "right" | "up" | "down";
      className?: string;
      size?: number;
      disabled?: boolean;
    }) => {
      if (orientation === "left") {
        return (
          <ChevronLeft
            size={16}
            strokeWidth={2}
            className={iconClassName}
            aria-hidden="true"
          />
        );
      }
      return (
        <ChevronRight
          size={16}
          strokeWidth={2}
          className={iconClassName}
          aria-hidden="true"
        />
      );
    },
  };

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("w-fit", className)}
      classNames={{ ...classNames, ...mergedClassNames }}
      components={{ ...defaultComponents, ...userComponents }}
      {...props}
    />
  );
}

Calendar.displayName = "Calendar";

export { Calendar };
