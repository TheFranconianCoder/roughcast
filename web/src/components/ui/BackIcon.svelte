<script lang="ts">
  let { size = 14 }: { size?: number } = $props();
</script>

<svg
  class="back-arrow"
  width={size}
  height={size}
  viewBox="0 0 20 20"
  fill="none"
  aria-hidden="true"
>
  <path
    d="M16 10H4M9 5l-5 5 5 5"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>

<style>
  .back-arrow {
    flex: none;
  }
</style>
