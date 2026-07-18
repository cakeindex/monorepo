export async function register() {
  const { assertPublicWeb3Config } = await import("@/lib/web3/server-config");
  assertPublicWeb3Config();
}
