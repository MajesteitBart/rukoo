export function expired(request, now = Date.now()) { return Boolean(request && request.deadline) && now > request.deadline; }
