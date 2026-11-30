export async function request(path, input) {
  const options = input ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) } : {};
  const response = await fetch(path, { ...options, cache: "no-store", credentials: "same-origin" });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return data;
}
