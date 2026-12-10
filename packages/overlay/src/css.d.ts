/**
 * Type declaration for raw CSS text imports bundled by esbuild.
 */
declare module "*.css" {
  const css: string;
  export default css;
}
