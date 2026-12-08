"use client";

import { useRef } from "react";
import { Button, type ButtonProps } from "./Button";

export interface FileButtonProps extends Omit<ButtonProps, "onClick" | "onSelect"> {
  accept?: string;
  onSelect: (file: File) => void;
}

export function FileButton({ accept, onSelect, ...buttonProps }: FileButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button {...buttonProps} onClick={() => inputRef.current?.click()} />
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (picked) onSelect(picked);
        }}
      />
    </>
  );
}
