const ROOT_HOST = "lsocean.us.ci";
const WWW_ORIGIN = "https://www.lsocean.us.ci";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.hostname === ROOT_HOST) {
      const destination = new URL(`${url.pathname}${url.search}`, WWW_ORIGIN);
      return Response.redirect(destination.toString(), 301);
    }

    return env.ASSETS.fetch(request);
  },
};
