param([string]$Out, [string]$Parts, [int]$Lead)
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $english = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
  if ($english) { $synth.SelectVoice($english.VoiceInfo.Name) }
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono)
  $synth.SetOutputToWaveFile($Out, $format)
  $prompt = New-Object System.Speech.Synthesis.PromptBuilder
  if ($Lead -gt 0) { $prompt.AppendBreak([TimeSpan]::FromMilliseconds($Lead)) }
  foreach ($part in $Parts.Split('|')) { $prompt.AppendText($part); $prompt.AppendBreak([TimeSpan]::FromMilliseconds(2500)) }
  $synth.Speak($prompt)
} finally { $synth.Dispose() }
