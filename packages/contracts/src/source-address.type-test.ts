import type { ScratchOwner } from "./address.js";
import { sourceAddress } from "./protocol/source-address.js";
import type { ResolvedWorkAuthority, WorkAuthorityDto, WorkHandle } from "./works/index.js";

declare const workHandle: WorkHandle;
declare const parsedAuthority: Extract<ScratchOwner, { kind: "work" }>;
declare const dto: WorkAuthorityDto;
declare const resolved: ResolvedWorkAuthority;

// @ts-expect-error raw strings cannot establish stable Work authority
sourceAddress("scratch", "notes.md", { kind: "work", workHandle: "drafting" });
// @ts-expect-error a grammar-only WorkHandle is not resolved authority
sourceAddress("scratch", "notes.md", { kind: "work", workHandle });
// @ts-expect-error parsed Work syntax is not resolved authority
sourceAddress("scratch", "notes.md", parsedAuthority);
// @ts-expect-error JSON DTOs do not grant the opaque server capability
sourceAddress("scratch", "notes.md", dto);
sourceAddress("scratch", "notes.md", resolved);
