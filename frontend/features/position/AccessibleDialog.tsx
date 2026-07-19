"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import styles from "./position.module.css";

interface AccessibleDialogProps {
  open: boolean;
  title: string;
  description: string;
  busy?: boolean;
  preventClose?: boolean;
  onClose: () => void;
  children: ReactNode;
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

const subscribeToBrowser = () => () => undefined;
const getBrowserSnapshot = () => true;
const getServerSnapshot = () => false;

export function AccessibleDialog({
  open,
  title,
  description,
  busy = false,
  preventClose = false,
  onClose,
  children,
}: AccessibleDialogProps) {
  const isBrowser = useSyncExternalStore(
    subscribeToBrowser,
    getBrowserSnapshot,
    getServerSnapshot,
  );
  const portalTarget = isBrowser ? document.body : null;
  const backdropRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const closeStateRef = useRef({ onClose, preventClose });
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    closeStateRef.current = { onClose, preventClose };
  }, [onClose, preventClose]);

  useEffect(() => {
    if (!open || !portalTarget) return;

    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const container = containerRef.current;
    const firstFocusable = container?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    (firstFocusable ?? container)?.focus();

    const backdrop = backdropRef.current;
    const backgroundState = new Map<
      HTMLElement,
      { inert: boolean; hadAriaHidden: boolean; ariaHidden: string | null }
    >();

    function hideBackground(element: HTMLElement) {
      if (element === backdrop || backgroundState.has(element)) return;
      backgroundState.set(element, {
        inert: element.inert,
        hadAriaHidden: element.hasAttribute("aria-hidden"),
        ariaHidden: element.getAttribute("aria-hidden"),
      });
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
    }

    for (const element of Array.from(document.body.children)) {
      if (element instanceof HTMLElement) hideBackground(element);
    }

    const backgroundObserver = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof HTMLElement && node.parentElement === document.body) {
            hideBackground(node);
          }
        }
      }
    });
    backgroundObserver.observe(document.body, { childList: true });

    function onKeyDown(event: KeyboardEvent) {
      if (!containerRef.current) return;
      if (event.key === "Escape") {
        const closeState = closeStateRef.current;
        if (!closeState.preventClose) {
          event.preventDefault();
          closeState.onClose();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        containerRef.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!containerRef.current.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      backgroundObserver.disconnect();
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;

      for (const [element, { inert, hadAriaHidden, ariaHidden }] of backgroundState) {
        element.inert = inert;
        if (hadAriaHidden && ariaHidden !== null) {
          element.setAttribute("aria-hidden", ariaHidden);
        } else {
          element.removeAttribute("aria-hidden");
        }
      }

      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open, portalTarget]);

  if (!open || !portalTarget) return null;

  return createPortal(
    <div
      ref={backdropRef}
      className={styles.dialogBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !preventClose) onClose();
      }}
    >
      <div
        ref={containerRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy}
        tabIndex={-1}
      >
        <header className={styles.dialogHeader}>
          <div>
            <p className={styles.dialogEyebrow}>Secure transaction</p>
            <h2 id={titleId}>{title}</h2>
            <p id={descriptionId}>{description}</p>
          </div>
          <button
            className={styles.iconButton}
            type="button"
            aria-label={`Close ${title}`}
            onClick={onClose}
            disabled={preventClose}
          >
            ×
          </button>
        </header>
        {children}
      </div>
    </div>,
    portalTarget,
  );
}
