export type DocumentPresentation = {
  editable: boolean;
  collaborationDecorations: boolean;
  toolbar: boolean;
  bindingOwner: "desktop-document-host" | "mobile-project-document-host";
};

export const DESKTOP_DOCUMENT_PRESENTATION: DocumentPresentation = {
  editable: true,
  collaborationDecorations: true,
  toolbar: true,
  bindingOwner: "desktop-document-host",
};

export const EMBEDDED_DOCUMENT_PRESENTATION: DocumentPresentation = {
  ...DESKTOP_DOCUMENT_PRESENTATION,
  toolbar: false,
};

export const PHONE_DOCUMENT_PRESENTATION: DocumentPresentation = {
  editable: true,
  collaborationDecorations: false,
  toolbar: true,
  bindingOwner: "mobile-project-document-host",
};
