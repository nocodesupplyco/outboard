declare module "virtual:outboard/options" {
  const options: Record<string, string>;
  export default options;
}
declare module "virtual:outboard/corpus" {
  /** The corpus's content files as the build read them, by corpus path. */
  const files: Record<string, string>;
  export default files;
}
