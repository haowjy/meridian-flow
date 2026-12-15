export {
  classifyInlineCodeTarget,
  classifyLinkTarget,
  internalClipboardTarget,
  isInternalLinkTarget,
  type LinkTarget,
  linkInputStepsAsideFromReferences,
  linkTargetHref,
  linkTargetLabel,
  normalizeLinkHref,
} from "@meridian/contracts";
export {
  type CreatableLinkScheme,
  isCreatableLinkScheme,
  isLinkDocumentAddress,
  linkAheadAddress,
  linkedDocumentName,
} from "./link-address";
export {
  type AssignedLink,
  assignWrittenHref,
  indexedDocumentAt,
  indexedFolderAt,
  indexedTrashedDocumentAt,
  type LinkAssignmentDocument,
  type LinkAssignmentIndex,
  type LinkAssignmentScope,
} from "./link-assignment";
export {
  LINK_CHIP_ICONS,
  type LinkChipIcon,
  linkChip,
  linkChipAttributes,
  linkChipDetail,
  referenceChip,
} from "./link-chip";
export {
  clipboardLinkAddress,
  clipboardLinkProject,
  clipboardLinkRef,
  clipboardLinkScope,
  clipboardPictureRef,
  clipboardUploadRef,
  LINK_ADDRESS_ATTRIBUTE,
  LINK_PROJECT_ATTRIBUTE,
  LINK_REF_ATTRIBUTE,
} from "./link-clipboard";
export {
  canFollowLink,
  followLink,
  type InternalLinkNavigator,
  MIDDLE_BUTTON,
} from "./link-navigation";
export { createLinkRequester, type LinkRequester } from "./link-requester";
export {
  createLinkAnswerCache,
  type DocumentAnswer,
  goneLinkDocumentId,
  type InternalLinkResolver,
  type LinkAnswer,
  type LinkAnswerCache,
  type LinkKey,
  type LinkQuestion,
  type LinkResolutionEntry,
  type LocalLinkAnswer,
  linkAnswerFollowable,
  linkCacheKey,
  linkFolderId,
  linkKeyOfAttrs,
  pictureKeyOfNode,
} from "./link-resolution";
export {
  type LinkDragSource,
  type LinkFollowOutcome,
  type LinkFormRequest,
  type LinkHint,
  type LinkMenuRequest,
  type LinkRange,
  type LinkSurface,
  type LinkSurfaceState,
  linkMenuRange,
} from "./link-surface";
export type { WikilinkPasteCatalog } from "./wikilink-paste";
