import React from 'react';
import { createPortal } from 'react-dom';

interface ModalPortalProps {
  children: React.ReactNode;
}

/**
 * Renders modals/dialogs directly into document.body so fixed overlays
 * always sit above sticky headers, bottom navigation bars, and section animations.
 */
export const ModalPortal: React.FC<ModalPortalProps> = ({ children }) => {
  if (typeof document === 'undefined' || !document.body) {
    return <>{children}</>;
  }
  return createPortal(children, document.body);
};
