"use client";

import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft } from 'lucide-react';

export type DropdownMenuItem =
  | { type?: 'item'; label: string; onClick: () => void; icon?: React.ReactNode; rightIcon?: React.ReactNode; preventCloseOnClick?: boolean }
  | { type: 'submenu'; label: string; icon?: React.ReactNode; rightIcon?: React.ReactNode; renderSubmenu: (closeAll: () => void) => React.ReactNode }
  | { type: 'divider' }
  | { type: 'custom'; content: React.ReactNode };

interface DropdownMenuProps {
  buttonContent: React.ReactNode;
  items: DropdownMenuItem[];
  style?: React.CSSProperties;
  menuStyle?: React.CSSProperties;
  /** What screen readers announce for the (icon-only) button. */
  label?: string;
}

// Kept this far from the window's edges
const EDGE = 8;

export default function DropdownMenu({ buttonContent, items, style, menuStyle, label = 'خيارات' }: DropdownMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const [subIndex, setSubIndex] = useState<number | null>(null);
  const [subPlace, setSubPlace] = useState<{ top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const subAnchorRef = useRef<HTMLElement | null>(null);

  const closeAll = () => {
    setIsOpen(false);
    setSubIndex(null);
    setSubPlace(null);
  };

  // The menu is drawn over the whole page (in <body>), so a row that scrolls
  // sideways or a card that clips its picture can't cut it off. It opens under
  // the button, starting at its left edge; above it when there's no room below,
  // and moved in when it would leave the window.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const button = menuRef.current?.getBoundingClientRect();
    const list = listRef.current;
    if (!button || !list) return;
    const { width, height } = list.getBoundingClientRect();
    const below = button.bottom + 8;
    const bottomEdge = window.innerHeight - 88;
    const top = below + height <= bottomEdge ? below : Math.max(EDGE, button.top - 8 - height);
    const left = Math.min(Math.max(EDGE, button.left), window.innerWidth - EDGE - width);
    setPlace({ top, left });
  }, [isOpen]);

  // Position cascading submenu cleanly to the left of the parent menu (RTL), flipping right if needed
  useLayoutEffect(() => {
    if (!isOpen || subIndex === null) return;
    const parent = listRef.current?.getBoundingClientRect();
    const anchor = subAnchorRef.current?.getBoundingClientRect();
    const sub = submenuRef.current;
    if (!parent || !anchor || !sub) return;
    const { width, height } = sub.getBoundingClientRect();
    const preferLeft = parent.left - width - 6;
    const left = preferLeft >= EDGE
      ? preferLeft
      : Math.min(window.innerWidth - EDGE - width, parent.right + 6);
    const bottomEdge = window.innerHeight - 88;
    const top = Math.max(EDGE, Math.min(anchor.top - 6, bottomEdge - height));
    setSubPlace({ top, left });
  }, [isOpen, subIndex, place]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !menuRef.current?.contains(target) &&
        !listRef.current?.contains(target) &&
        !submenuRef.current?.contains(target)
      ) {
        closeAll();
      }
    };
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeAll(); };
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (listRef.current?.contains(target) || submenuRef.current?.contains(target))) return;
      closeAll();
    };
    // It stays where it opened, so it closes when what's under it moves
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", closeAll);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", closeAll);
    };
  }, [isOpen]);

  const activeSubItem = subIndex !== null ? items[subIndex] : null;

  return (
    <div ref={menuRef} style={{ position: 'relative', display: 'inline-block', ...style }}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={(e) => {
          e.stopPropagation();
          if (isOpen) closeAll();
          else setIsOpen(true);
        }}
        style={{
          background: 'transparent',
          border: 'none',
          cursor: 'pointer',
          padding: 0,
          color: 'inherit',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {buttonContent}
      </button>

      {isOpen && createPortal(
        <>
          <div ref={listRef} role="menu" onClick={(e) => e.stopPropagation()} style={{
            backgroundColor: '#282828',
            borderRadius: '6px',
            boxShadow: '0 16px 32px rgba(0,0,0,0.55)',
            minWidth: '280px',
            padding: '4px',
            overflow: 'hidden',
            ...menuStyle,
            // Its place is worked out above, whatever menuStyle says
            position: 'fixed',
            top: place?.top ?? 0,
            bottom: 'auto',
            left: place?.left ?? 0,
            right: 'auto',
            margin: 0,
            zIndex: 9000,
            // Measured first, out of sight, then put in its place
            visibility: place ? 'visible' : 'hidden',
          }}>
            {items.map((item, index) => {
              if (item.type === 'divider') {
                return <div key={index} style={{ height: '1px', backgroundColor: 'rgba(255,255,255,0.1)', margin: '4px 6px' }} />;
              }
              if (item.type === 'custom') {
                return <div key={index}>{item.content}</div>;
              }
              if (item.type === 'submenu') {
                const subOpen = subIndex === index;
                return (
                  <button
                    key={index}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={subOpen}
                    onMouseEnter={(e) => {
                      subAnchorRef.current = e.currentTarget;
                      setSubIndex(index);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      subAnchorRef.current = e.currentTarget;
                      setSubIndex(subOpen ? null : index);
                    }}
                    style={{
                      width: '100%',
                      padding: '11px 14px',
                      borderRadius: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      background: subOpen ? 'rgba(255,255,255,0.1)' : 'transparent',
                      border: 'none',
                      color: '#fff',
                      fontSize: '14px',
                      cursor: 'pointer',
                      transition: 'background 0.16s',
                      textAlign: 'right',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
                      {item.icon && <span style={{ color: '#b3b3b3', display: 'flex' }}>{item.icon}</span>}
                      <span>{item.label}</span>
                    </div>
                    <span style={{ color: '#b3b3b3', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {item.rightIcon}
                      <ChevronLeft size={16} />
                    </span>
                  </button>
                );
              }

              return (
                <button
                  key={index}
                  type="button"
                  role="menuitem"
                  onMouseEnter={() => {
                    if (subIndex !== null && !submenuRef.current?.contains(document.activeElement)) {
                      setSubIndex(null);
                      setSubPlace(null);
                    }
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!item.preventCloseOnClick) {
                      closeAll();
                    }
                    item.onClick();
                  }}
                  style={{
                    width: '100%',
                    padding: '11px 14px',
                    borderRadius: '4px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    background: 'transparent',
                    border: 'none',
                    color: '#fff',
                    fontSize: '14px',
                    cursor: 'pointer',
                    transition: 'background 0.16s',
                    textAlign: 'right'
                  }}
                  onMouseOver={(e) => e.currentTarget.style.backgroundColor = 'rgba(255,255,255,0.1)'}
                  onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1 }}>
                    {item.icon && <span style={{ color: '#b3b3b3', display: 'flex' }}>{item.icon}</span>}
                    <span>{item.label}</span>
                  </div>
                  {item.rightIcon && <span style={{ color: '#b3b3b3', display: 'flex' }}>{item.rightIcon}</span>}
                </button>
              );
            })}
          </div>

          {activeSubItem && activeSubItem.type === 'submenu' ? (
            <div
              ref={submenuRef}
              role="menu"
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                top: subPlace?.top ?? 0,
                left: subPlace?.left ?? 0,
                zIndex: 9010,
                minWidth: '240px',
                maxWidth: '280px',
                backgroundColor: '#282828',
                borderRadius: '6px',
                boxShadow: '0 16px 32px rgba(0,0,0,0.6)',
                padding: '6px',
                visibility: subPlace ? 'visible' : 'hidden',
              }}
            >
              {activeSubItem.renderSubmenu(closeAll)}
            </div>
          ) : null}
        </>,
        document.body
      )}
    </div>
  );
}
