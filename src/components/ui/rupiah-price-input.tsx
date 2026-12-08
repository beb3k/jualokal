import type { ComponentProps } from "react";

import { Input } from "./input";

type RupiahPriceInputProps = Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & {
  digits: string;
  onDigitsChange: (digits: string) => void;
};

function groupThousands(digits: string) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function RupiahPriceInput({ digits, onDigitsChange, ...props }: RupiahPriceInputProps) {
  return (
    <Input
      {...props}
      inputMode="numeric"
      type="text"
      value={groupThousands(digits)}
      onChange={(event) => {
        const input = event.currentTarget;
        if (!/^[\d.]*$/.test(input.value)) return;

        // Keep the same digits to the right of the caret when grouping changes.
        const suffix = input.value.slice(input.selectionStart ?? input.value.length);
        const digitsAfterCaret = suffix.replaceAll(".", "").length;
        const nextDigits = input.value.replaceAll(".", "").replace(/^0+(?=\d)/, "");
        const formatted = groupThousands(nextDigits);
        let caret = formatted.length;
        let remaining = digitsAfterCaret;
        while (caret > 0 && remaining > 0) {
          if (formatted[--caret] !== ".") remaining--;
        }
        if (formatted[caret - 1] === "." && (event.nativeEvent as InputEvent).inputType === "deleteContentBackward") {
          caret--;
        }
        input.value = formatted;
        input.setSelectionRange(caret, caret);
        onDigitsChange(nextDigits);
      }}
    />
  );
}
