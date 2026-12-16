const defaultUserAgent = "weather-forecast-accuracy";

export const nwsHeaders = () => ({ "User-Agent": process.env.NWS_USER_AGENT || defaultUserAgent, Accept: "application/geo+json" });

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

// Retries network failures, 429 and 5xx (api.weather.gov is occasionally flaky); other 4xx fail immediately.
export async function getJson<T>(url: string, headers: Record<string, string> = {}, attempts = 4): Promise<T> {
  const safeUrl = url.replace(/(pirateweather\.net\/forecast\/)[^/]+/, "$1***");
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return await response.json() as T;
      throw new HttpError(response.status, `${response.status} ${response.statusText} for ${safeUrl}`);
    } catch (error) {
      lastError = error;
      if (error instanceof HttpError && error.status !== 429 && error.status < 500) throw error;
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
  throw lastError;
}
