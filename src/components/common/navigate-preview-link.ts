export function navigateTopLevelPreviewLink(
  target: string | null | undefined,
  href: string,
  location: Pick<Location, "assign">,
): boolean {
  if (target?.trim().toLowerCase() !== "_top") {
    return false;
  }

  location.assign(href);
  return true;
}
