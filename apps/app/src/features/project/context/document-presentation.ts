export type DocumentPresentation = {
  editable: boolean;
  collaborationDecorations: boolean;
  toolbar: boolean;
  wordCount: boolean;
  bindingOwner: "desktop-document-host" | "mobile-project-document-host";
};

export const DESKTOP_DOCUMENT_PRESENTATION: DocumentPresentation = {
  editable: true,
  collaborationDecorations: true,
  toolbar: true,
  wordCount: true,
  bindingOwner: "desktop-document-host",
};

export const POPOUT_DOCUMENT_PRESENTATION: DocumentPresentation = {
  ...DESKTOP_DOCUMENT_PRESENTATION,
  toolbar: false,
  wordCount: false,
};

export const PHONE_DOCUMENT_PRESENTATION: DocumentPresentation = {
  editable: true,
  collaborationDecorations: false,
  toolbar: true,
  wordCount: true,
  bindingOwner: "mobile-project-document-host",
};
