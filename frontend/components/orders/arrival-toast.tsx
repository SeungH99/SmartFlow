"use client";

import { useEffect, useRef } from "react";
import { useToast } from "@/components/ui/toast";
import { takeArrivalToast } from "@/lib/orders";

// The one-time toast the screen before this one left (「초안을 삭제했습니다」 on the order list, 「같은 품목으로 새 초안을 만들었습니다」
// on the new draft). Taken once, when the screen opens; a note of another person or organization, or an old one, shows nothing.
export function useArrivalToast(userId: string, orgId: string) {
  const toast = useToast();
  const taken = useRef(false);
  useEffect(() => {
    if (taken.current) return;
    taken.current = true;
    try {
      const message = takeArrivalToast(window.sessionStorage, { userId, orgId, now: Date.now() });
      if (message) toast(message);
    } catch {
      // No storage: no toast.
    }
  }, [userId, orgId, toast]);
}
