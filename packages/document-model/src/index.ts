export {
  type ApplyOpsOptions,
  type ApplyOpsResult,
  applyOps,
  type ShapeOp,
} from "./apply-ops.js";
export {
  applyBlocks,
  type BlockChange,
  type ChangeSelection,
  changedBlocks,
  discardBlocks,
  indexChanges,
  type PressChanges,
  type PressOptions,
  selectChanges,
} from "./changes.js";
export {
  type CommitAuthor,
  readCommitMessage,
  type TurnAuthor,
} from "./commit-message.js";
export {
  decodeEnvelope,
  type Envelope,
  EnvelopeError,
  encodeEnvelope,
} from "./envelope.js";
export {
  inMap,
  inText,
  scoped,
} from "./handles.js";
export {
  editSince,
  holdsEdit,
  type StoredEdit,
  undoEdits,
  versionOf,
} from "./invert.js";
export {
  combineParagraphOrigins,
  encodeParagraphOrigin,
  mergeParagraphOrigin,
  type ParagraphOriginEvent,
  type ParagraphOriginKind,
  type ParsedParagraphOrigin,
  parseParagraphOrigin,
  readBlockOrigin,
  type StoredParagraphOrigin,
  writeBlockOrigin,
} from "./origin.js";
export {
  freshPeerId,
  freshServerPeerId,
  isServerPeer,
  type PeerId,
} from "./peer.js";
export {
  emptyParagraphOf,
  isDerivedEmpty,
  type ReadSince,
  readDocument,
  readInline,
  shownUnits,
  structureValues,
  type TextUnit,
  textUnits,
  unitEditors,
} from "./read.js";
export {
  canRestoreDraftBlock,
  removedOnPath,
  restore,
  UNTRACKED_ORIGIN,
} from "./removals.js";
export {
  CorruptDocBytesError,
  HistoryCutoffError,
  type Imported,
  type ImportedBatch,
  RoomDocs,
} from "./room-docs.js";
export {
  type Attrs,
  type BlockId,
  baseTextKey,
  blockOfText,
  COMMENT_MARK,
  COMMENT_STYLE_PREFIX,
  configureDoc,
  type DocKey,
  type InlineItem,
  type Marks,
  markNameOf,
  type NodeRule,
  pieceKey,
  type ShapeBlock,
  type ShapeSchema,
  STRUCTURE_KEY,
  STRUCTURE_MAPS,
  type StructureMap,
  type StyleExpand,
  sameValue,
  storedAttrs,
  TEXT_KEY,
  type TextDocKey,
} from "./shape.js";
export {
  type Removal,
  removalOf,
  StructureView,
} from "./structure.js";
export {
  type Edit,
  type EditValues,
  putBackValues,
  readOf,
  type SetValue,
  type TextOp,
  type TextSpan,
  takeBack,
  valuesOf,
} from "./take-back.js";
export {
  replaceText,
  type TextRules,
} from "./text.js";
export {
  batchEnd,
  type DocVersion,
  decodeDocVersion,
  decodeRoomVersion,
  docCovers,
  docVersion,
  encodeDocVersion,
  encodeRoomVersion,
  mergeVersion,
  plainVersion,
  type RoomVersion,
  updateEnd,
  versionCovers,
  withVector,
} from "./version.js";
export {
  type DocChange,
  encodeChanges,
  type WriteOptions,
  writeDocument,
} from "./write.js";
