/**
 * A long name (a file path, `Haptics.NotificationFeedbackType.Success`) as HTML that may go on to the next line after
 * a slash or a dot, so a narrow screen does not cut a word in two. Copying the text adds nothing to it.
 */
export const breakable = (text: string): string => text
  .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  .replace(/[\\/](?=[^\s\\/])|\.(?=[A-Za-z])/g, '$&<wbr>');
