# GPU Speed (Fast, Relax, Turbo)

- id: 32016412137741
- updated_at: 2026-12-10T23:14:27Z
- html_url: https://docs.midjourney.com/hc/en-us/articles/32016412137741-GPU-Speed-Fast-Relax-Turbo
- sha256: db7c4f1f0633c1dfb92e3d2082110e115d5a412c0b6008b5a6a6ad4f108eddf9

### To change how fast your images and videos are made, adjust your GPU speed.

Turbo mode is not supported in V9. For more information about V9, see our Version article. 
Midjourney uses powerful Graphics Processing Units (GPUs) to handle the prompts you give it and turn them into images and videos. When you subscribe to Midjourney, you're actually buying time to use these GPUs. Think of GPU time like the data you get with a cell phone plan. We offer 3 different GPU speeds to choose from: Fast, Relax, and Turbo.
Note: It's important to understand that GPU time is different from the time you're spending on our website or in Discord, and even from the actual time you wait for your creations. GPU time is only used when Midjourney is actively working to create images/videos for you.
## Fast Mode

When you're in Fast mode, you're tapping into your Fast time. This is a set amount of GPU time you receive each month with your Midjourney subscription. Each time your subscription renews, your Fast time is reset. So, it's smart to use up your Fast time before the month ends, because any unused time doesn't carry over to the next month.
To check how much Fast time you have left, head to your Manage Subscription page and look at the usage details. If you're in Discord, you can use the info command to see your remaining Fast time.
#### How much GPU time does a prompt cost?

Processing one image prompt usually takes about one minute of GPU time, and one video prompt about eight minutes. But remember, different tasks can use more or less. Upscaling images, using nonstandard aspect ratios, or older versions might require more time. 

|
| Approximate GPU Cost
|

| V9 SD Prompt
| 1 minute
|

| V9 HD Prompt
| 2 minutes
|

| V9 Variation
| 1 minute
|

| V9 Draft Prompt
| 0.5 minutes
|

| Grid Upscale (Discord only)
| 0 (no cost)
|

| V9 4K Upscale
| 2.5 minutes
|

| V8.2 Edit Model SD Prompt
| 1 minute
|

| V8.2 Edit Model HD Prompt
| 2.3 minutes
|

| V8.2 Thinking Rerun
| 1.5 minutes SD, 2 minutes HD
|

| V7 Omni Reference Prompt
| 2 minutes
|

| Batch of 4 SD Videos
| 8 minutes
|

| Batch of 4 HD Videos
| 26 minutes
|

If you need more Fast time before your plan renews, you can purchase additional Fast time on your Manage Subscription page or you may be able to complete tasks on our website to earn free Fast time.
## Relax Mode

Relax mode for images is only available to those with Standard, Pro, and Mega Plans. When you switch to Relax mode, you're using your Relax time, which is unlimited. This means you can create as many images as you want each month without using your Fast time. The tradeoff? Images will take longer to generate compared to Fast mode.
Relax mode for SD videos is limited to the Pro and Mega Plans.
#### How Long Does Relax Mode Take?

In Relax mode, your prompt requests wait in line to be processed as GPUs free up. This means you might experience wait times ranging from 0 to 30 minutes. How long you wait can depend on how much you've used Relax Mode compared to other users. If you use Relax mode less often, you'll typically have shorter wait times.
#### Limitations

Permutation prompts, the repeat parameter, HD resolution videos, and Max Upscale (a legacy upscaler) are not available while using Relax mode. Relax mode for videos (SD resolution) is only available on the Pro and Mega Plans.
## Turbo Mode

Want your images super fast? Turbo mode is for you! When you switch to Turbo mode, you're using your Fast time. This mode taps into a special, high-speed GPU pool that can generate images up to four times faster than Fast mode. 
Keep in mind that Turbo mode uses double the Fast time for each image. You can enjoy Turbo mode with Midjourney versions 7 and earlier. If the Turbo GPUs aren’t available or you're on an incompatible version, your job will switch automatically to Fast Mode.
Remember, Turbo mode is experimental, so its availability and costs might change anytime.
## Switching Speeds

Your website and Discord settings are synced. This means that if you change your settings in one place, they'll automatically change in the other—including your generation speed. Double-check your settings to make sure they're set the way you want them before you generate images and videos!
- With Settings: You can choose a default GPU speed for all your images in the Settings menu under the Imagine bar. Once you set it, this speed will apply to all your future prompts.

With Parameters: To override your default generation speed for a specific prompt, you can add the --fast, --relax, or --turbo parameter at the end of your prompt in the Imagine bar.

- With Commands: Use /relax, /fast, or /turbo as a standalone command in Discord to switch between speeds.
With Settings: Use the settings command and choose 🐢 Relax Mode 🐇 Fast Mode or ⚡ Turbo Mode from the menu.
With Parameters: To override your default speed for a specific prompt, you can add the --fast, --relax, or --turbo parameter at the end.
