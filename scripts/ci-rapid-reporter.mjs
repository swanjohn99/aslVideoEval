export default async function* rapidReporter(events) {
  for await (const {type,data} of events) {
    if (['test:pass','test:fail','test:diagnostic','test:summary'].includes(type))
      yield JSON.stringify({type,data})+'\n';
  }
}
