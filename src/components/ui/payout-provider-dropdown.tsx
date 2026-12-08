import { Check, ChevronDown } from "@/components/ui/animated-icons";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { PAYOUT_PROVIDERS } from "@/seller-domain";

export type PayoutProviderId = (typeof PAYOUT_PROVIDERS)[number];

type ProviderMeta = {
  id: PayoutProviderId;
  name: string;
  kind: "Bank" | "E-wallet";
  bg: string;
  accent: string;
};

const PROVIDER_OPTIONS: readonly ProviderMeta[] = [
  { id: "BCA", name: "BCA", kind: "Bank", bg: "#0060AF", accent: "#E6F2FC" },
  { id: "Mandiri", name: "Mandiri", kind: "Bank", bg: "#003D79", accent: "#FDB813" },
  { id: "BNI", name: "BNI", kind: "Bank", bg: "#005E6A", accent: "#F15A22" },
  { id: "BRI", name: "BRI", kind: "Bank", bg: "#00529B", accent: "#F37021" },
  { id: "GoPay", name: "GoPay", kind: "E-wallet", bg: "#00AED6", accent: "#FFFFFF" },
  { id: "OVO", name: "OVO", kind: "E-wallet", bg: "#4C3494", accent: "#FFFFFF" },
  { id: "DANA", name: "DANA", kind: "E-wallet", bg: "#118EEA", accent: "#FFFFFF" },
  { id: "ShopeePay", name: "ShopeePay", kind: "E-wallet", bg: "#EE4D2D", accent: "#FFFFFF" },
];

export function PayoutProviderLogo({
  provider,
  size = 28,
}: {
  provider: string;
  size?: number;
}) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    fill: "none",
    "aria-hidden": true as const,
    className: "jl-provider-logo-svg",
  };

  switch (provider) {
    case "BCA":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#0060AF" />
          <path
            d="M8.5 11.2c2.1-2.5 5.1-3.4 7.5-1.2 2.4-2.2 5.4-1.3 7.5 1.2-1.8.8-3.4 1.2-4.8.7.6 1.2.3 2.5-.9 3.3-1.1.7-2.5.7-3.6 0-1.2-.8-1.5-2.1-.9-3.3-1.4.5-3 .1-4.8-.7Z"
            fill="#88C8FF"
            opacity="0.92"
          />
          <text
            x="16"
            y="24.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.8"
            fontWeight="800"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
            letterSpacing="0.3"
          >
            BCA
          </text>
        </svg>
      );
    case "Mandiri":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#003D79" />
          <path
            d="M5.5 15.5c4.2-4.4 9.2-4.9 13.8-1.8 2.6 1.8 5.2 1.9 7.2.4-2.4 3.4-6.4 4.1-10.4 1.6-3.4-2.1-7-1.9-10.6-.2Z"
            fill="#FDB813"
          />
          <text
            x="16"
            y="24.6"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="6.7"
            fontWeight="700"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
          >
            mandiri
          </text>
        </svg>
      );
    case "BNI":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#005E6A" />
          <path d="M5 9.5h22l-3.2 3.2H5V9.5Z" fill="#F15A22" />
          <text
            x="16"
            y="23.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.4"
            fontWeight="800"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
            letterSpacing="0.4"
          >
            BNI
          </text>
        </svg>
      );
    case "BRI":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#00529B" />
          <rect x="4.5" y="4.5" width="23" height="23" rx="6" stroke="#FFFFFF" strokeOpacity="0.28" strokeWidth="1.5" />
          <path d="M8.5 10.5h15v2.4h-15z" fill="#F37021" rx="1" />
          <text
            x="16"
            y="22.8"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.4"
            fontWeight="800"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
            letterSpacing="0.5"
          >
            BRI
          </text>
        </svg>
      );
    case "GoPay":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#00AED6" />
          <rect x="7.5" y="9.5" width="17" height="13" rx="4" fill="#FFFFFF" />
          <circle cx="19.5" cy="16" r="2.3" fill="#00AED6" />
          <path d="M11 13.5h5" stroke="#00AED6" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );
    case "OVO":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#4C3494" />
          <circle cx="16" cy="16" r="7.5" stroke="#FFFFFF" strokeWidth="3.2" />
          <circle cx="16" cy="16" r="2.1" fill="#C4B5FD" />
        </svg>
      );
    case "DANA":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#118EEA" />
          <path
            d="M7.5 13.5c2.6-2 5.4-2 8.2 0 2.7 2 5.4 2 8.8-.2v4.3c-3.4 2.1-6.1 2.1-8.8.1-2.8-2-5.6-2-8.2 0v-4.2Z"
            fill="#FFFFFF"
          />
          <path
            d="M7.5 19.6c2.6-1.7 5.4-1.7 8.2 0 2.7 1.7 5.4 1.7 8.8-.2v2.7c-3.4 1.8-6.1 1.8-8.8.1-2.8-1.7-5.6-1.7-8.2 0v-2.6Z"
            fill="#BAE6FD"
          />
        </svg>
      );
    case "ShopeePay":
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#EE4D2D" />
          <path
            d="M12.2 12.2v-1a3.8 3.8 0 0 1 7.6 0v1"
            stroke="#FFFFFF"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <rect x="8.5" y="12" width="15" height="12.2" rx="3.2" fill="#FFFFFF" />
          <path
            d="M18.3 15.8c-.4-.6-1.2-1-2.2-1-1.3 0-2.1.6-2.1 1.4 0 .8.6 1.2 1.9 1.5 1.5.3 2.5.8 2.5 2 0 1.2-1.1 2-2.6 2-1.3 0-2.3-.5-2.8-1.2"
            stroke="#EE4D2D"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="9" fill="#173C2B" />
          <text
            x="16"
            y="20"
            textAnchor="middle"
            fill="#FFFDF8"
            fontSize="11"
            fontWeight="800"
            fontFamily="Inter, ui-sans-serif, system-ui, sans-serif"
          >
            {provider.slice(0, 2).toUpperCase() || "Rp"}
          </text>
        </svg>
      );
  }
}

type PayoutProviderDropdownProps = {
  id: string;
  labelId: string;
  value: string;
  onChange: (nextProvider: PayoutProviderId) => void;
  onBlur?: () => void;
  disabled?: boolean;
};

export function PayoutProviderDropdown({
  id,
  labelId,
  value,
  onChange,
  onBlur,
  disabled = false,
}: PayoutProviderDropdownProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() => {
    const idx = PROVIDER_OPTIONS.findIndex((p) => p.id === value);
    return idx >= 0 ? idx : 0;
  });
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

  const selectedOption = PROVIDER_OPTIONS.find((p) => p.id === value) ?? null;

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setOpen(false);
        onBlur?.();
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open, onBlur]);

  function selectOption(option: ProviderMeta) {
    onChange(option.id);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        const currentIdx = PROVIDER_OPTIONS.findIndex((p) => p.id === value);
        setActiveIndex(currentIdx >= 0 ? currentIdx : 0);
        setOpen(true);
        return;
      }
      setActiveIndex((prev) =>
        event.key === "ArrowDown"
          ? (prev + 1) % PROVIDER_OPTIONS.length
          : (prev - 1 + PROVIDER_OPTIONS.length) % PROVIDER_OPTIONS.length,
      );
    } else if (event.key === "Enter" || event.key === " ") {
      if (open) {
        event.preventDefault();
        const option = PROVIDER_OPTIONS[activeIndex];
        if (option) selectOption(option);
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      onBlur?.();
    }
  }

  const banks = PROVIDER_OPTIONS.filter((p) => p.kind === "Bank");
  const ewallets = PROVIDER_OPTIONS.filter((p) => p.kind === "E-wallet");

  return (
    <div className="jl-provider-dropdown" ref={dropdownRef}>
      <button
        aria-controls={listboxId}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-labelledby={labelId}
        className={`jl-provider-trigger${open ? " is-open" : ""}${selectedOption ? " has-value" : ""}`}
        disabled={disabled}
        id={id}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => {
            const next = !prev;
            if (next) {
              const idx = PROVIDER_OPTIONS.findIndex((p) => p.id === value);
              setActiveIndex(idx >= 0 ? idx : 0);
            } else {
              onBlur?.();
            }
            return next;
          });
        }}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
        role="combobox"
        type="button"
      >
        {selectedOption ? (
          <>
            <PayoutProviderLogo provider={selectedOption.id} size={26} />
            <span className="jl-provider-trigger-text">
              <strong>{selectedOption.name}</strong>
              <small>{selectedOption.kind}</small>
            </span>
          </>
        ) : (
          <span className="jl-provider-placeholder">Select bank or e-wallet</span>
        )}
        <ChevronDown
          aria-hidden="true"
          className={`size-4 jl-provider-chevron${open ? " is-open" : ""}`}
        />
      </button>

      {open ? (
        <div
          aria-labelledby={labelId}
          className="jl-provider-menu"
          id={listboxId}
          role="listbox"
        >
          <div className="jl-provider-group">
            <span className="jl-provider-group-label">Indonesian Banks</span>
            {banks.map((option) => {
              const optionIndex = PROVIDER_OPTIONS.findIndex((p) => p.id === option.id);
              const isSelected = option.id === value;
              const isActive = optionIndex === activeIndex;
              return (
                <button
                  aria-selected={isSelected}
                  className={`jl-provider-option${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                  key={option.id}
                  onClick={() => selectOption(option)}
                  onMouseEnter={() => setActiveIndex(optionIndex)}
                  role="option"
                  type="button"
                >
                  <PayoutProviderLogo provider={option.id} size={26} />
                  <span className="jl-provider-option-name">{option.name}</span>
                  <span className="jl-provider-option-kind">{option.kind}</span>
                  {isSelected ? (
                    <Check aria-hidden="true" className="size-4 jl-provider-check" />
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="jl-provider-divider" />

          <div className="jl-provider-group">
            <span className="jl-provider-group-label">E-Wallets</span>
            {ewallets.map((option) => {
              const optionIndex = PROVIDER_OPTIONS.findIndex((p) => p.id === option.id);
              const isSelected = option.id === value;
              const isActive = optionIndex === activeIndex;
              return (
                <button
                  aria-selected={isSelected}
                  className={`jl-provider-option${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                  key={option.id}
                  onClick={() => selectOption(option)}
                  onMouseEnter={() => setActiveIndex(optionIndex)}
                  role="option"
                  type="button"
                >
                  <PayoutProviderLogo provider={option.id} size={26} />
                  <span className="jl-provider-option-name">{option.name}</span>
                  <span className="jl-provider-option-kind">{option.kind}</span>
                  {isSelected ? (
                    <Check aria-hidden="true" className="size-4 jl-provider-check" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
